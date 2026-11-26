;(() => {
  if (window !== window.top || globalThis.__teraxSearchPage) return;
  const words = crypto.getRandomValues(new Uint32Array(4));
  const nonce = Array.from(words, n => n.toString(16).padStart(8, '0')).join('');
  let pending;
  let resolveBind;
  let rejectBind;
  globalThis.__teraxSearchPage = {
    nonce, epoch: null, counters: {palette: 0, sidebar: 0},
    bind() {
      if (pending) return pending;
      if (this.epoch !== null) return Promise.resolve(this.epoch);
      let timer;
      pending = new Promise((resolve, reject) => {
        resolveBind = resolve;
        rejectBind = reject;
        timer = setTimeout(() => reject(Error('CANCELLED')), 11000);
        window.__TAURI_INTERNALS__.invoke('fs_search_page_init', {nonce}).catch(reject);
      }).finally(() => {
        clearTimeout(timer);
        pending = null;
        resolveBind = null;
        rejectBind = null;
      });
      return pending;
    },
    fail(n) {
      if (n === nonce) rejectBind?.(Error('CANCELLED'));
    },
    receive(n, epoch) {
      if (n !== nonce || !/^[1-9][0-9]*$/.test(epoch)) return false;
      if (this.epoch !== null && BigInt(epoch) < BigInt(this.epoch)) return false;
      this.epoch = epoch;
      resolveBind?.(epoch);
      return true;
    },
    next(consumer) {
      if (this.epoch === null) throw Error('CANCELLED');
      if (consumer !== 'palette' && consumer !== 'sidebar') throw Error('INVALID_QUERY');
      const id = this.counters[consumer] + 1;
      if (!Number.isSafeInteger(id)) throw Error('INVALID_QUERY');
      this.counters[consumer] = id;
      return {pageEpoch: this.epoch, consumer, requestId: id};
    }
  };
})();
