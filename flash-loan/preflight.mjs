#!/usr/bin/env node
// Diamond Flash Loan Preflight • Node.js 22+ • No wallet, SDK or install.
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const ORIGIN = 'https://diamond.btc-intel.workers.dev';
// Same public recipient as the merchant's /diamond_browser_checkout.js.
const RECIPIENT = '0x440d635d2e32376d61b4a84872a34205d07d9d7e';
const POOL = '0xa238dd80c259a72e81d7e4664a9801593f98d1c5';
const PROVIDER = '0xe20fcbdbffc4dd138ce8b2e6fbb6cb49777ad64d';
export const ASSETS = {
  USDC: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', 6, '0x4e65fe4dba92790696d040ac24aa414708f5c0ab'],
  WETH: ['0x4200000000000000000000000000000000000006', 18, '0xd4a0e0b9149bcee3c920d2e00b5de09138fd8bb7'],
  cbBTC: ['0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf', 8, '0xbdb9300b7cde636d9cd4aff00f6f009ffbbc8ee6']
};
export const PRODUCTS = {
  token_check: ['token', 'Contract controls on a Base token used along the route'],
  evm_screen: ['evm_address', 'Public sanctions-list indicators for an EVM address'],
  token_risk: ['token', 'Market activity and risk findings for a Base token']
};
const MAX = (1n << 128n) - 1n;
class CheckError extends Error {}
function ensure(ok, code) { if (!ok) throw new CheckError(code); }
function reason(error) { return error instanceof CheckError ? error.message : 'network_or_format_error'; }
const isAddress = x => typeof x === 'string' && /^0x[a-fA-F0-9]{40}$/.test(x) && BigInt(x) !== 0n;

export function atomic(amount, decimals) {
  ensure(typeof amount === 'string' && amount.length <= 60 &&
    /^(0|[1-9]\d*)(\.\d+)?$/.test(amount), 'use_plain_decimal_amount');
  const [whole, frac = ''] = amount.split('.');
  ensure(frac.length <= decimals, 'too_many_decimals');
  const n = BigInt(whole + frac.padEnd(decimals, '0'));
  ensure(n > 0n && n <= MAX, 'amount_out_of_range');
  return n;
}
function units(n, d) {
  const s = n.toString().padStart(d + 1, '0');
  return (s.slice(0, -d) + '.' + s.slice(-d)).replace(/\.?0+$/, '');
}
function reportOptions() {
  return Object.entries(PRODUCTS).map(([id, [input, purpose]]) => ({
    product: id, input, purpose, price_cap_usdc: '0.10', requires_approval: true,
    check_price: ORIGIN + '/api/offers?product=' + id + '&max_usdc=0.10',
    checkout: ORIGIN + '/checkout?product=' + id + '&ref=flashloan'
  }));
}
async function rpcBatch(rpc, calls, request, attempt=0) {
  const body = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i+1, method, params }));
  const res = await request(rpc, { method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
  ensure(res.status === 200, 'rpc_unavailable');
  const list = await res.json();
  ensure(Array.isArray(list) && list.length === calls.length, 'incomplete_batch');
  const byId = new Map(list.map(row => [row?.id, row]));
  // Public RPC backends may disagree on the latest block for a moment.
  // Retry only a lagging pinned read at that same height. Never retry a quote.
  const complete = list.every(v=>v?.jsonrpc==='2.0') && body.every(v=>byId.has(v.id));
  const lagging = body.some(({id,method,params})=>{
    const row=byId.get(id);
    return (method==='eth_call' && /^block not found\b/i.test(row?.error?.message || '')) ||
      (method==='eth_getBlockByNumber' && params[0]!=='latest' && row?.result===null && !row.error);
  });
  if (complete && lagging && attempt<2) {
    await delay(500*(attempt+1));
    return rpcBatch(rpc,calls,request,attempt+1);
  }
  return body.map(({id}) => {
    const row = byId.get(id);
    ensure(row?.jsonrpc === '2.0' && !('error' in row) && row.result != null, 'bad_rpc_reply');
    return row.result;
  });
}
function blockCheck(b, now) {
  ensure(typeof b?.number === 'string' && /^0x[1-9a-f][0-9a-f]{0,15}$/i.test(b.number) &&
    typeof b.hash === 'string' && /^0x[\da-f]{64}$/i.test(b.hash) &&
    typeof b.timestamp === 'string' && /^0x[\da-f]{1,14}$/i.test(b.timestamp), 'bad_block');
  const age = Math.floor(now()/1000) - Number(b.timestamp);
  ensure(age >= -5 && age <= 30, 'stale_block');
}
const slot = a => a.slice(2).padStart(64, '0');
async function reserve(asset, rpc, request, now) {
  const url = new URL(rpc);
  ensure(url.protocol === 'https:' && !url.username && !url.password && !url.hash, 'invalid_rpc_url');
  const run = calls => rpcBatch(url, calls, request);
  const [chain, block] = await run([['eth_chainId',[]], ['eth_getBlockByNumber',['latest',false]]]);
  ensure(chain === '0x2105', 'wrong_chain');
  blockCheck(block, now);
  const [token, decimals, aToken] = ASSETS[asset];
  const read = (to, data) => ['eth_call', [{to, data:'0x'+data}, block.number]];
  const rows = await run([
    read(PROVIDER,'026b1d5f'),             // getPool()
    read(POOL,'074b2e43'),                 // FLASHLOAN_PREMIUM_TOTAL()
    read(POOL,'c44b11f7'+slot(token)),     // getConfiguration(asset)
    read(POOL,'6fb07f96'+slot(token)),     // getVirtualUnderlyingBalance(asset)
    read(POOL,'cff027d9'+slot(token)),     // getReserveAToken(asset)
    read(token,'313ce567'),               // decimals()
    read(token,'70a08231'+slot(aToken)),   // balanceOf(aToken)
    read(aToken,'18160ddd')               // totalSupply()
  ]);
  ensure(rows.every(v => typeof v==='string' && /^0x[a-f0-9]{64}$/i.test(v)), 'bad_abi_word');
  const [pool, bps, config, virtual, aTokenId, precision, balance, supply] = rows.map(BigInt);
  ensure(pool === BigInt(POOL) && aTokenId === BigInt(aToken), 'deployment_changed');
  ensure(precision === BigInt(decimals) && ((config>>48n)&255n) === precision, 'decimals_mismatch');
  ensure(bps <= 10000n && virtual <= MAX, 'invalid_reserve_data');
  const [same] = await run([['eth_getBlockByNumber',[block.number,false]]]);
  blockCheck(same, now);
  ensure(same.number===block.number && same.hash===block.hash &&
    same.timestamp===block.timestamp, 'block_changed');
  return {block, bps, config, virtual, balance, supply};
}

// Only request a price for the report and public target explicitly chosen by the caller.
export async function quote(product, target, request = fetch) {
  ensure(Object.hasOwn(PRODUCTS, product) && isAddress(target), 'invalid_report_or_target');
  const resource = ORIGIN + '/api/x402/' + product;
  const url = resource + '?' + PRODUCTS[product][0] + '=' + target;
  const res = await request(url, {method:'GET', redirect:'error', signal:AbortSignal.timeout(25000)});
  await res.body?.cancel();
  ensure(res.status === 402, 'quote_unavailable');
  const raw = res.headers.get('payment-required');
  ensure(raw && raw.length < 60000, 'missing_quote');
  const q = JSON.parse(Buffer.from(raw,'base64').toString('utf8'));
  ensure(q.x402Version===2 && [resource,url].includes(q.resource?.url) &&
    Array.isArray(q.accepts) && q.accepts.length===1, 'unexpected_quote');
  const a = q.accepts[0];
  ensure(a?.network==='eip155:8453' && a.scheme==='exact' && a.amount==='100000' &&
    a.asset?.toLowerCase()===ASSETS.USDC[0] && isAddress(a.payTo) &&
    a.payTo.toLowerCase()===RECIPIENT, 'unexpected_terms');
  return { status:'quote_only', product, request_url:url, price_usdc:'0.10', network:a.network,
    asset:a.asset, quoted_recipient:a.payTo, matches_pinned_recipient:true, requires_approval:true,
    next_step:'Independently verify recipient and refresh terms in your approved x402 client before any purchase.' };
}

export async function preflight({asset, amount, demo=false, product, target},
  {rpc=process.env.BASE_RPC_URL || 'https://mainnet.base.org', request=fetch, now=Date.now}={}) {
  ensure(Object.hasOwn(ASSETS,asset), 'unsupported_asset');
  const [address,decimals] = ASSETS[asset];
  const n = atomic(amount, decimals);
  const wantsQuote = product !== undefined || target !== undefined;
  ensure(!wantsQuote || (!demo && Object.hasOwn(PRODUCTS, product) && isAddress(target)),
    'choose_one_report_and_public_target_in_live_mode');
  const scale = 10n ** BigInt(decimals);
  const sample = 20000n * scale;
  const data = demo ? {bps:5n,config:(BigInt(decimals)<<48n)|(1n<<56n)|(1n<<63n),
    virtual:sample, balance:sample, supply:sample} : await reserve(asset,rpc,request,now);
  const {bps,config,virtual,balance,supply,block} = data;
  const upper = [virtual,balance,supply].reduce((a,b) => a<b?a:b);
  const premium = (n*bps + 9999n)/10000n;
  const flags = {active:!!(config&(1n<<56n)), paused:!!(config&(1n<<60n)), flash_enabled:!!(config&(1n<<63n))};
  const blocks = [];
  if (!flags.active) blocks.push('inactive');
  if (flags.paused) blocks.push('paused');
  if (!flags.flash_enabled) blocks.push('flash_loan_disabled');
  if (n>upper) blocks.push('insufficient_liquidity');
  const fmt = v => units(v,decimals);
  const result = {
    schema:'diamond.flash-loan.v1', mode:demo?'demo':'live', chain_id:8453, pool:POOL,
    method:'Aave V3 flashLoanSimple', asset, address, decimals,
    block:demo ? null : {number:BigInt(block.number).toString(), hash:block.hash,
      timestamp:new Date(Number(block.timestamp)*1000).toISOString()},
    status:demo?'demo':blocks.length?'blocked':'within_snapshot_limits', reasons:blocks, flags,
    amount:fmt(n), liquidity_ceiling:fmt(upper), shortfall:fmt(n>upper?n-upper:0n),
    premium_bps:Number(bps), premium_estimate:fmt(premium), repayment_estimate:fmt(n+premium),
    repayment_atomic:(n+premium).toString(), spent_usdc:'0', execution_allowed:false,
    excludes:['gas','slippage','other fees','receiver logic','future changes'],
    optional_reports:demo||blocks.length||wantsQuote?[]:reportOptions()
  };
  if (wantsQuote && !blocks.length) {
    try {
      const offer = await quote(product,target,request);
      blockCheck(block, now);
      result.report = offer;
    } catch(e) {
      result.report = {status:'unavailable',product,reason:reason(e)};
      result.optional_reports = [];
      try { blockCheck(block,now); } catch { result.status='unknown'; }
    }
  }
  return result;
}
export function parse(args) {
  const opts={};
  while (args.length) {
    const key=args.shift();
    if (key==='--demo' && !opts.demo) {opts.demo=true;continue;}
    ensure(['--asset','--amount','--quote','--target'].includes(key) && args.length, 'invalid_arguments');
    const field = key==='--quote'?'product':key.slice(2);
    ensure(!Object.hasOwn(opts,field), 'duplicate_argument');
    opts[field]=args.shift();
  }
  return opts;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv.length===3 && process.argv[2]==='--help') {
    console.log('node preflight.mjs --asset USDC|WETH|cbBTC --amount DECIMAL [--demo | --quote token_check|evm_screen|token_risk --target PUBLIC_ADDRESS]');
    console.log('Default is a live read on Base. Demo is offline. Quotes never pay. A snapshot does not guarantee execution.');
    process.exit(0);
  }
  try {
    const result = await preflight(parse(process.argv.slice(2)));
    console.log(JSON.stringify(result));
    if (result.report?.status==='unavailable') process.exitCode=3;
    else if (result.status==='blocked') process.exitCode=2;
  } catch(e) {
    console.log(JSON.stringify({status:'unknown',reason:reason(e),spent_usdc:'0',execution_allowed:false}));
    process.exitCode=1;
  }
}
