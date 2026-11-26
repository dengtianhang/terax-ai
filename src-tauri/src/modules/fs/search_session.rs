use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Instant;
use tauri::{State, WebviewWindow};

pub const PAGE_INIT: &str = include_str!("search_page_init.js");

pub const MAX_REQUEST: u64 = 9_007_199_254_740_991;
const MAX_WINDOWS: usize = 8;
const MAX_PROBES: usize = 4;
const PROBE_TTL: u64 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Consumer {
    Palette,
    Sidebar,
}
impl Consumer {
    pub fn parse(value: Option<&str>) -> Result<Self, String> {
        match value {
            None | Some("palette") => Ok(Self::Palette),
            Some("sidebar") => Ok(Self::Sidebar),
            _ => Err("INVALID_QUERY".into()),
        }
    }
    fn index(self) -> usize {
        match self {
            Self::Palette => 0,
            Self::Sidebar => 1,
        }
    }
}

pub struct SearchTicket {
    cancelled: Arc<AtomicBool>,
    pub request_id: u64,
}
impl SearchTicket {
    pub fn is_superseded(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}
impl Drop for SearchTicket {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }
}
#[derive(Default)]
struct Slot {
    high: u64,
    running: Option<Arc<AtomicBool>>,
}
impl Slot {
    fn retire(&mut self) {
        if let Some(flag) = self.running.take() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}
struct Page {
    nonce: String,
    epoch: String,
    slots: [Slot; 2],
}
struct Probe {
    token: u128,
    nonce: String,
    generation: u64,
    expires: u64,
}
#[derive(Default)]
struct Window {
    generation: u64,
    page: Option<Page>,
    probes: Vec<Probe>,
}
impl Window {
    fn retire(&mut self) {
        if let Some(mut page) = self.page.take() {
            for slot in &mut page.slots {
                slot.retire();
            }
        }
    }
}
#[derive(Default)]
struct StateData {
    windows: HashMap<String, Window>,
    last_epoch: u64,
}
pub struct SearchSessions {
    state: Mutex<StateData>,
    clock: Instant,
}
impl Default for SearchSessions {
    fn default() -> Self {
        Self {
            state: Mutex::new(StateData::default()),
            clock: Instant::now(),
        }
    }
}
impl SearchSessions {
    fn lock(&self) -> Result<std::sync::MutexGuard<'_, StateData>, String> {
        self.state.lock().map_err(|_| "SCAN_FAILED".into())
    }
    fn now(&self) -> u64 {
        self.clock.elapsed().as_secs()
    }
    fn init_at(&self, window: &str, nonce: &str, now: u64, token: u128) -> Result<(), String> {
        if window.is_empty() || window.len() > 64 || nonce.is_empty() || nonce.len() > 128 {
            return Err("INVALID_QUERY".into());
        }
        if token == 0 {
            return Err("SCAN_FAILED".into());
        }
        let mut state = self.lock()?;
        if !state.windows.contains_key(window) && state.windows.len() >= MAX_WINDOWS {
            return Err("SCAN_FAILED".into());
        }
        let w = state.windows.entry(window.into()).or_default();
        w.probes.retain(|p| p.expires > now);
        if w.probes.len() >= MAX_PROBES || w.probes.iter().any(|p| p.token == token) {
            return Err("SCAN_FAILED".into());
        }
        let expires = now.checked_add(PROBE_TTL).ok_or("SCAN_FAILED")?;
        w.probes.push(Probe {
            token,
            nonce: nonce.into(),
            generation: w.generation,
            expires,
        });
        Ok(())
    }
    fn confirm_at(
        &self,
        window: &str,
        nonce: &str,
        now: u64,
        token: u128,
    ) -> Result<String, String> {
        let mut state = self.lock()?;
        let w = state.windows.get_mut(window).ok_or("CANCELLED")?;
        let index = w
            .probes
            .iter()
            .position(|p| p.token == token)
            .ok_or("CANCELLED")?;
        if w.probes[index].nonce != nonce {
            return Err("CANCELLED".into());
        }
        let probe = w.probes.remove(index);
        if probe.expires <= now || probe.generation != w.generation {
            return Err("CANCELLED".into());
        }
        if let Some(page) = &w.page {
            if page.nonce == nonce {
                return Ok(page.epoch.clone());
            }
        }
        let generation = w.generation.checked_add(1).ok_or("SCAN_FAILED")?;
        let epoch = state.last_epoch.checked_add(1).ok_or("SCAN_FAILED")?;
        state.last_epoch = epoch;
        let w = state.windows.get_mut(window).ok_or("CANCELLED")?;
        w.retire();
        w.generation = generation;
        w.page = Some(Page {
            nonce: nonce.into(),
            epoch: epoch.to_string(),
            slots: Default::default(),
        });
        Ok(epoch.to_string())
    }
    fn slot<'a>(
        state: &'a mut StateData,
        window: &str,
        epoch: Option<&str>,
        consumer: Consumer,
    ) -> Result<&'a mut Slot, String> {
        let epoch = epoch.ok_or("INVALID_QUERY")?;
        let page = state
            .windows
            .get_mut(window)
            .and_then(|w| w.page.as_mut())
            .ok_or("CANCELLED")?;
        if epoch != page.epoch {
            return Err("CANCELLED".into());
        }
        Ok(&mut page.slots[consumer.index()])
    }
    pub fn register(
        &self,
        window: &str,
        epoch: Option<&str>,
        consumer: Option<&str>,
        id: Option<u64>,
    ) -> Result<SearchTicket, String> {
        require_search_label(window)?;
        self.begin(window, epoch, Consumer::parse(consumer)?, id)
    }
    pub fn begin(
        &self,
        window: &str,
        epoch: Option<&str>,
        consumer: Consumer,
        id: Option<u64>,
    ) -> Result<SearchTicket, String> {
        let mut state = self.lock()?;
        let slot = Self::slot(&mut state, window, epoch, consumer)?;
        let id = id
            .or_else(|| slot.high.checked_add(1))
            .filter(|n| *n > 0 && *n <= MAX_REQUEST)
            .ok_or("INVALID_QUERY")?;
        if id <= slot.high {
            return Err("CANCELLED".into());
        }
        slot.retire();
        slot.high = id;
        let cancelled = Arc::new(AtomicBool::new(false));
        slot.running = Some(cancelled.clone());
        Ok(SearchTicket {
            cancelled,
            request_id: id,
        })
    }
    pub fn cancel(
        &self,
        window: &str,
        epoch: Option<&str>,
        consumer: Consumer,
        id: Option<u64>,
    ) -> Result<(), String> {
        let id = id
            .filter(|n| *n > 0 && *n <= MAX_REQUEST)
            .ok_or("INVALID_QUERY")?;
        let mut state = self.lock()?;
        let slot = Self::slot(&mut state, window, epoch, consumer)?;
        if id >= slot.high {
            slot.high = id;
            slot.retire();
        }
        Ok(())
    }
    pub fn started(&self, window: &str) {
        if let Ok(mut state) = self.lock() {
            if let Some(w) = state.windows.get_mut(window) {
                w.retire();
                w.probes.clear();
                if let Some(generation) = w.generation.checked_add(1) {
                    w.generation = generation;
                } else {
                    state.windows.remove(window);
                }
            }
        }
    }
    pub fn destroyed(&self, window: &str) {
        if let Ok(mut state) = self.lock() {
            if let Some(mut w) = state.windows.remove(window) {
                w.retire();
            }
        }
    }
    fn abandon_probe(&self, window: &str, token: u128) {
        if let Ok(mut state) = self.lock() {
            if let Some(w) = state.windows.get_mut(window) {
                w.probes.retain(|p| p.token != token);
            }
        }
    }
}

fn require_search_label(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err("NOT_AUTHORIZED".into());
    }
    Ok(())
}
pub fn require_search_window(window: &WebviewWindow) -> Result<(), String> {
    require_search_label(window.label())
}
#[tauri::command]
pub fn fs_search_page_init(
    window: WebviewWindow,
    sessions: State<'_, SearchSessions>,
    nonce: String,
) -> Result<(), String> {
    require_search_window(&window)?;
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| "SCAN_FAILED")?;
    let token = u128::from_le_bytes(bytes);
    sessions.init_at(window.label(), &nonce, sessions.now(), token)?;
    let n = serde_json::to_string(&nonce).map_err(|_| "SCAN_FAILED")?;
    let t = serde_json::to_string(&token.to_string()).map_err(|_| "SCAN_FAILED")?;
    if window.eval(format!("(() => {{const b=globalThis.__teraxSearchPage;if(b?.nonce==={n}) window.__TAURI_INTERNALS__.invoke('fs_search_page_confirm',{{nonce:{n},probe:{t}}}).catch(()=>b.fail({n}));}})()" )).is_err() {
        sessions.abandon_probe(window.label(), token); return Err("SCAN_FAILED".into());
    }
    Ok(())
}
#[tauri::command]
pub fn fs_search_page_confirm(
    window: WebviewWindow,
    sessions: State<'_, SearchSessions>,
    nonce: String,
    probe: String,
) -> Result<(), String> {
    require_search_window(&window)?;
    if probe.len() > 39 {
        return Err("INVALID_QUERY".into());
    }
    let token = probe.parse::<u128>().map_err(|_| "INVALID_QUERY")?;
    let epoch = sessions.confirm_at(window.label(), &nonce, sessions.now(), token)?;
    let n = serde_json::to_string(&nonce).map_err(|_| "SCAN_FAILED")?;
    let e = serde_json::to_string(&epoch).map_err(|_| "SCAN_FAILED")?;
    window
        .eval(format!("globalThis.__teraxSearchPage?.receive({n},{e})"))
        .map_err(|_| "SCAN_FAILED".into())
}
#[tauri::command]
pub fn fs_grep_cancel(
    window: WebviewWindow,
    sessions: State<'_, SearchSessions>,
    page_epoch: String,
    consumer: Option<String>,
    request_id: u64,
) -> Result<(), String> {
    require_search_window(&window)?;
    sessions.cancel(
        window.label(),
        Some(&page_epoch),
        Consumer::parse(consumer.as_deref())?,
        Some(request_id),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn bind(s: &SearchSessions, window: &str, nonce: &str, token: u128) -> String {
        s.init_at(window, nonce, 0, token).unwrap();
        s.confirm_at(window, nonce, 0, token).unwrap()
    }
    #[test]
    fn session_windows_consumers_and_cancel_are_independent() {
        let s = SearchSessions::default();
        let a = bind(&s, "A", "docA", 11);
        let b = bind(&s, "B", "docB", 22);
        let pa = s.begin("A", Some(&a), Consumer::Palette, Some(1)).unwrap();
        let sa = s.begin("A", Some(&a), Consumer::Sidebar, Some(1)).unwrap();
        let sb = s.begin("B", Some(&b), Consumer::Sidebar, Some(1)).unwrap();
        s.cancel("A", Some(&a), Consumer::Sidebar, Some(1)).unwrap();
        assert!(sa.is_superseded());
        assert!(!pa.is_superseded());
        assert!(!sb.is_superseded());
        assert!(s.begin("B", Some(&a), Consumer::Sidebar, Some(2)).is_err());
    }
    #[test]
    fn session_aba_old_messages_and_cancel_before_start_never_revive() {
        let s = SearchSessions::default();
        let e = bind(&s, "A", "doc", 1);
        let a1 = s.begin("A", Some(&e), Consumer::Sidebar, Some(1)).unwrap();
        let _b = s.begin("A", Some(&e), Consumer::Sidebar, Some(2)).unwrap();
        let a3 = s.begin("A", Some(&e), Consumer::Sidebar, Some(3)).unwrap();
        assert!(a1.is_superseded());
        assert!(s.begin("A", Some(&e), Consumer::Sidebar, Some(2)).is_err());
        assert!(s.begin("A", Some(&e), Consumer::Sidebar, Some(3)).is_err());
        s.cancel("A", Some(&e), Consumer::Sidebar, Some(1)).unwrap();
        assert!(!a3.is_superseded());
        s.cancel("A", Some(&e), Consumer::Sidebar, Some(4)).unwrap();
        assert!(a3.is_superseded());
        assert!(s.begin("A", Some(&e), Consumer::Sidebar, Some(4)).is_err());
        assert_eq!(
            s.begin("A", Some(&e), Consumer::Sidebar, None)
                .unwrap()
                .request_id,
            5
        );
    }
    #[test]
    fn session_started_missing_started_and_late_confirm_are_cas_guarded() {
        let s = SearchSessions::default();
        let e1 = bind(&s, "A", "old", 1);
        let old = s
            .begin("A", Some(&e1), Consumer::Sidebar, Some(100))
            .unwrap();
        s.init_at("A", "old", 0, 2).unwrap();
        let e2 = bind(&s, "A", "new", 3);
        assert!(old.is_superseded());
        assert!(s.confirm_at("A", "old", 0, 2).is_err());
        let new = s.begin("A", Some(&e2), Consumer::Sidebar, Some(1)).unwrap();
        assert!(s
            .begin("A", Some(&e1), Consumer::Sidebar, Some(101))
            .is_err());
        assert!(s
            .cancel("A", Some(&e1), Consumer::Sidebar, Some(101))
            .is_err());
        assert!(!new.is_superseded());
        s.started("A");
        assert!(new.is_superseded());
        assert!(s.begin("A", Some(&e2), Consumer::Sidebar, None).is_err());
        let e3 = bind(&s, "A", "third", 4);
        assert_ne!(e3, e2);
        let third = s.begin("A", Some(&e3), Consumer::Sidebar, Some(1)).unwrap();
        s.destroyed("A");
        assert!(third.is_superseded());
        let e4 = bind(&s, "A", "fourth", 5);
        assert_ne!(e4, e3);
        assert!(s.begin("A", Some(&e3), Consumer::Sidebar, Some(2)).is_err());
    }
    #[test]
    fn session_same_realm_rebind_keeps_high_watermark_and_ticket() {
        let s = SearchSessions::default();
        let e = bind(&s, "A", "doc", 1);
        let old = s
            .begin("A", Some(&e), Consumer::Palette, Some(100))
            .unwrap();
        assert_eq!(bind(&s, "A", "doc", 2), e);
        assert!(!old.is_superseded());
        assert_eq!(
            s.begin("A", Some(&e), Consumer::Palette, None)
                .unwrap()
                .request_id,
            101
        );
    }
    #[test]
    fn session_probe_wrong_nonce_window_expiry_capacity_do_not_retire_live_page() {
        let s = SearchSessions::default();
        let e = bind(&s, "A", "doc", 1);
        let live = s.begin("A", Some(&e), Consumer::Palette, Some(1)).unwrap();
        s.init_at("A", "next", 0, 2).unwrap();
        assert!(s.confirm_at("B", "next", 0, 2).is_err());
        assert!(s.confirm_at("A", "wrong", 0, 2).is_err());
        for n in 3..6 {
            s.init_at("A", "next", 0, n).unwrap();
        }
        assert!(s.init_at("A", "last", 0, 6).is_err());
        assert!(!live.is_superseded());
        assert!(s.confirm_at("A", "next", PROBE_TTL, 2).is_err());
        s.init_at("A", "next", PROBE_TTL, 7).unwrap();
        assert!(s.init_at("A", "next", PROBE_TTL, 7).is_err());
        let _next = s.confirm_at("A", "next", PROBE_TTL, 7).unwrap();
        assert!(s.confirm_at("A", "next", PROBE_TTL, 7).is_err());
        assert!(live.is_superseded());
    }
    #[test]
    fn session_missing_identity_ids_overflow_and_invalid_consumer_fail_closed() {
        let s = SearchSessions::default();
        let e = bind(&s, "A", "doc", 1);
        for epoch in [None, Some("0"), Some("01"), Some("bogus")] {
            assert!(s.begin("A", epoch, Consumer::Sidebar, None).is_err());
            assert!(s.cancel("A", epoch, Consumer::Sidebar, Some(1)).is_err());
        }
        assert!(s.cancel("A", Some(&e), Consumer::Sidebar, None).is_err());
        for id in [0, MAX_REQUEST + 1, u64::MAX] {
            assert!(s.begin("A", Some(&e), Consumer::Sidebar, Some(id)).is_err());
        }
        s.begin("A", Some(&e), Consumer::Sidebar, Some(MAX_REQUEST))
            .unwrap();
        assert!(s.begin("A", Some(&e), Consumer::Sidebar, None).is_err());
        assert_eq!(Consumer::parse(None).unwrap(), Consumer::Palette);
        assert!(Consumer::parse(Some("explorer")).is_err());
    }
    #[test]
    fn command_adapter_validates_native_window_identity_and_registers_before_deferred_scan() {
        let s = SearchSessions::default();
        let e = bind(&s, "main", "doc", 1);
        assert_eq!(
            require_search_label("settings"),
            Err("NOT_AUTHORIZED".into())
        );
        assert!(s.register("settings", Some(&e), None, Some(1)).is_err());
        assert!(s.register("main", None, None, Some(1)).is_err());
        assert!(s
            .register("main", Some(&e), Some("other"), Some(1))
            .is_err());
        let old = s.register("main", Some(&e), None, Some(1)).unwrap();
        let new = s.register("main", Some(&e), None, Some(2)).unwrap();
        assert!(old.is_superseded());
        assert!(!new.is_superseded());
        s.cancel("main", Some(&e), Consumer::Palette, Some(3))
            .unwrap();
        assert!(s.register("main", Some(&e), None, Some(3)).is_err());
        assert!(new.is_superseded());
    }
    #[test]
    fn session_drop_retire_and_exact_large_epoch_have_bounded_state() {
        let s = SearchSessions::default();
        s.state.lock().unwrap().last_epoch = MAX_REQUEST;
        let e = bind(&s, "A", "doc", 1);
        assert_eq!(e, "9007199254740992");
        let ticket = s.begin("A", Some(&e), Consumer::Sidebar, Some(1)).unwrap();
        let flag = ticket.cancelled.clone();
        drop(ticket);
        assert!(flag.load(Ordering::SeqCst));
        assert!(s.begin("A", Some(&e), Consumer::Sidebar, Some(1)).is_err());
        s.state.lock().unwrap().last_epoch = u64::MAX;
        s.init_at("A", "next", 0, 2).unwrap();
        assert_eq!(s.confirm_at("A", "next", 0, 2), Err("SCAN_FAILED".into()));
        assert_eq!(
            s.begin("A", Some(&e), Consumer::Sidebar, None)
                .unwrap()
                .request_id,
            2
        );
        s.destroyed("A");
        assert!(s.state.lock().unwrap().windows.is_empty());
    }
    #[test]
    fn session_deferred_running_ticket_observes_retire_without_sleep() {
        let s = SearchSessions::default();
        let e = bind(&s, "A", "doc", 1);
        let ticket = s.begin("A", Some(&e), Consumer::Sidebar, Some(1)).unwrap();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            ready_tx.send(()).unwrap();
            release_rx.recv().unwrap();
            ticket.is_superseded()
        });
        ready_rx.recv().unwrap();
        s.started("A");
        release_tx.send(()).unwrap();
        assert!(worker.join().unwrap());
    }
    #[test]
    fn session_capacity_never_issues_untracked_tickets_and_destroy_releases_capacity() {
        let s = SearchSessions::default();
        let mut held = Vec::new();
        for n in 0..MAX_WINDOWS {
            let w = format!("w{n}");
            let e = bind(&s, &w, "doc", n as u128 + 1);
            held.push(s.begin(&w, Some(&e), Consumer::Sidebar, Some(1)).unwrap());
        }
        assert!(s.init_at("overflow", "doc", 0, 99).is_err());
        assert!(held.iter().all(|t| !t.is_superseded()));
        s.destroyed("w0");
        assert!(held[0].is_superseded());
        assert!(s.init_at("overflow", "doc", 0, 99).is_ok());
    }
}
