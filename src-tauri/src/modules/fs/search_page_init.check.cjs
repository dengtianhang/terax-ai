const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(process.argv[2], 'utf8');
function realm(invoke = () => Promise.resolve()) {
  const context = vm.createContext({crypto: require('node:crypto').webcrypto, setTimeout, clearTimeout, console});
  context.window = context;
  context.top = context;
  context.__TAURI_INTERNALS__ = {invoke};
  vm.runInContext(script, context);
  return context;
}
async function test() {
  const cases = [];
  async function check(name, body) { try { await body(); cases.push({name, passed:true}); } catch (error) { cases.push({name,passed:false,error:String(error)}); } }
  await check('同realm共享Promise和HMR计数且忽略初始化RPC回包', async () => {
    let calls = 0;
    const r = realm(() => { calls++; return Promise.resolve({epoch:'999'}); });
    const b = r.__teraxSearchPage;
    const p = b.bind(); assert.equal(b.bind(), p); assert.equal(calls, 1);
    await Promise.resolve(); assert.equal(b.epoch, null);
    assert.equal(b.receive('old', '1'), false);
    assert.equal(b.receive(b.nonce, '9007199254740993'), true);
    assert.equal(await p, '9007199254740993');
    assert.equal(b.receive(b.nonce, '9007199254740992'), false);
    assert.equal(b.next('sidebar').requestId, 1);
    vm.runInContext(script, r); assert.equal(r.__teraxSearchPage, b);
    assert.equal(b.next('sidebar').requestId, 2);
  });
  await check('未绑定和未知consumer不能分配ID', async () => {
    const b = realm().__teraxSearchPage;
    assert.throws(() => b.next('sidebar'), /CANCELLED/);
    b.receive(b.nonce, '1');
    assert.throws(() => b.next('explorer'), /INVALID_QUERY/);
    b.counters.sidebar = Number.MAX_SAFE_INTEGER;
    assert.throws(() => b.next('sidebar'), /INVALID_QUERY/);
  });
  await check('同步invoke错误清理共享pending后可重试', async () => {
    let calls = 0; const r = realm(() => { calls++; if (calls === 1) throw Error('SCAN_FAILED'); return Promise.resolve(); });
    const b = r.__teraxSearchPage;
    await assert.rejects(b.bind(), /SCAN_FAILED/);
    const next = b.bind(); assert.equal(calls, 2);
    b.receive(b.nonce, '1'); assert.equal(await next, '1');
  });
  await check('confirm失败清pending且旧nonce错误不冲掉新bind', async () => {
    const b = realm().__teraxSearchPage;
    const p = b.bind();
    b.fail('other'); assert.equal(b.bind(), p);
    b.fail(b.nonce); await assert.rejects(p, /CANCELLED/);
    const next = b.bind(); b.receive(b.nonce, '1'); await next;
  });
  await check('回包永不到达时绑定超时可重试且不永久持有resolver', async () => {
    let fire;
    const r = realm(); r.setTimeout = cb => { fire = cb; return 1; }; r.clearTimeout = () => {};
    const b = r.__teraxSearchPage; const p = b.bind();
    assert.equal(typeof fire, 'function'); fire();
    await assert.rejects(p, /CANCELLED/);
    const p2 = b.bind(); assert.notEqual(p2, p); b.receive(b.nonce, '1'); await p2;
  });
  await check('锁版Tauri真实前缀直接拼接后安装页桥并完成identity分配', async () => {
    const prefixPath = process.argv[3];
    assert.ok(prefixPath, '必须提供锁版 tauri-2.12.0/scripts/ipc-protocol.js');
    const prefix = fs.readFileSync(prefixPath, 'utf8');
    const r = vm.createContext({crypto: require('node:crypto').webcrypto, setTimeout, clearTimeout, console});
    r.window = r; r.top = r;
    const calls = [];
    r.__TAURI_INTERNALS__ = {
      invoke(command, payload) {
        calls.push({command, payload});
        if (command === 'fs_search_page_init') {
          assert.equal(payload.nonce, r.__teraxSearchPage.nonce);
          const nonce = JSON.stringify(payload.nonce);
          const probe = '340282366920938463463374607431768211455';
          vm.runInContext(`(() => {const b=globalThis.__teraxSearchPage;if(b?.nonce===${nonce}) window.__TAURI_INTERNALS__.invoke('fs_search_page_confirm',{nonce:${nonce},probe:'${probe}'});})()`, r);
        } else if (command === 'fs_search_page_confirm') {
          assert.equal(payload.probe, '340282366920938463463374607431768211455');
          assert.equal(payload.nonce, r.__teraxSearchPage.nonce);
          vm.runInContext(`globalThis.__teraxSearchPage.receive(${JSON.stringify(payload.nonce)},'9007199254740993')`, r);
        } else { throw Error('意外 IPC'); }
        return Promise.resolve();
      }
    };
    const rendered = prefix
      .replace('__TEMPLATE_invoke_key__', JSON.stringify('test-invoke-key'))
      .replace('__RAW_process_ipc_message_fn__', '(payload => ({contentType:"application/json",data:JSON.stringify(payload)}))')
      .replace('__TEMPLATE_os_name__', JSON.stringify('windows'))
      .replace('__TEMPLATE_fetch_channel_data_command__', JSON.stringify('test-channel'));
    vm.runInContext(rendered + script, r);
    assert.equal(typeof r.__TAURI_INTERNALS__.postMessage, 'function');
    assert.equal(typeof r.__teraxSearchPage.bind, 'function');
    assert.equal(await r.__teraxSearchPage.bind(), '9007199254740993');
    assert.deepEqual(calls.map(c => c.command), ['fs_search_page_init', 'fs_search_page_confirm']);
    assert.deepEqual(JSON.parse(JSON.stringify(r.__teraxSearchPage.next('sidebar'))), {
      pageEpoch:'9007199254740993', consumer:'sidebar', requestId:1,
    });
  });
  console.log(JSON.stringify(cases,null,2));
  assert.ok(cases.every(c => c.passed), '桥行为存在失败');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
