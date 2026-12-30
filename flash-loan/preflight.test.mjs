import test from 'node:test';
import assert from 'node:assert/strict';
import {preflight, ASSETS, atomic, parse, quote} from './preflight.mjs';

const input={asset:'USDC',amount:'10000'};
const target=ASSETS.WETH[0];
const opts={...input,product:'token_check',target};
const now=1798590000;
const hex=n=>'0x'+BigInt(n).toString(16);
const word=n=>'0x'+BigInt(n).toString(16).padStart(64,'0');
const config=(6n<<48n)|(1n<<56n)|(1n<<63n);
const value=10_000_000_000n;
const block={number:'0x5',timestamp:hex(now),hash:'0x'+'1'.repeat(64)};
const origin='https://diamond.btc-intel.workers.dev';
function payment(product='token_check',change={}) {
  const data={x402Version:2,resource:{url:origin+'/api/x402/'+product},accepts:[{
    network:'eip155:8453',scheme:'exact',asset:ASSETS.USDC[0],payTo:'0x440D635d2e32376d61b4a84872A34205D07D9D7e',
    amount:'100000',...change
  }]};
  return new Response(null,{status:402,headers:{'payment-required':Buffer.from(JSON.stringify(data)).toString('base64')}});
}
function fake(o={}) {
  const log=[];
  let time=now;
  const request=async(url,req)=>{
    const u=String(url);
    log.push([u,req]);
    assert.equal(req.redirect,'error');
    if(req.method==='GET') {
      assert.ok(u.startsWith(origin+'/api/x402/'));
      if(o.delay)time+=o.delay;
      return o.quote??payment();
    }
    assert.equal(u,'https://mainnet.base.org/');
    assert.equal(req.method,'POST');
    const calls=JSON.parse(req.body);
    const answers=calls.map(({id,method,params})=>{
      let result;
      if(method==='eth_chainId') result=o.chain??'0x2105';
      else if(method==='eth_getBlockByNumber') {
        assert.ok(params[0]==='latest'||params[0]==='0x5');
        result={...block,...o.block,...(params[0]==='latest'?{}:o.end)};
      } else {
        assert.equal(method,'eth_call');
        assert.equal(params[1],block.number);
        const sig=params[0].data.slice(2,10);
        const values={
          '026b1d5f':'0xa238dd80c259a72e81d7e4664a9801593f98d1c5',
          '074b2e43':5,'c44b11f7':config,'6fb07f96':value,
          'cff027d9':ASSETS.USDC[2],'313ce567':6,'70a08231':value+1n,'18160ddd':value+2n,...o.values
        };
        result=word(values[sig]);
      }
      return {id,jsonrpc:'2.0',result};
    }).reverse();
    if(o.change)o.change(answers);
    return Response.json(answers);
  };
  return {request,now:()=>time*1000,log,rpc:'https://mainnet.base.org'};
}
test('offline demo cannot trigger a report or a network request',async()=>{
  const env=fake();
  const r=await preflight({...input,demo:true},env);
  assert.equal(r.status,'demo');
  assert.equal(r.repayment_estimate,'10005');
  assert.deepEqual(r.optional_reports,[]);
  await assert.rejects(preflight({...opts,demo:true},env));
  assert.equal(env.log.length,0);
});
test('integer precision and unsupported or ambiguous inputs',async()=>{
  assert.equal(atomic('1.000000000000000001',18),1000000000000000001n);
  for(const amount of ['1.0000001','01','1e6','-1','0','2.','0.000000','NaN',' 2','9'.repeat(60),1])
    assert.throws(()=>atomic(amount,6));
  assert.throws(()=>parse(['--amount','42','--amount','22']));
  assert.throws(()=>parse(['--pay']));
  for(const x of [{asset:'constructor'},{product:'__proto__',target},{product:'token_check'},{target},
    {product:'evm_screen',target:'0x'+'0'.repeat(40)},{product:'token_check',target:target+'&x=1'}]){
    const env=fake();
    await assert.rejects(preflight({...input,...x},env));
    assert.equal(env.log.length,0);
  }
});
test('one pinned block, boundary accepted, no request to seller by default',async()=>{
  const env=fake(),r=await preflight(input,env);
  assert.equal(env.log.length,3);
  assert.ok(env.log.every(([url])=>url==='https://mainnet.base.org/'));
  assert.equal(r.status,'within_snapshot_limits');
  assert.equal(r.block.number,'5');
  assert.equal(r.liquidity_ceiling,'10000');
  assert.equal(r.premium_estimate,'5');
  assert.equal(r.repayment_atomic,'10005000000');
  assert.equal(r.execution_allowed,false);
  assert.equal(r.optional_reports.length,3);
  assert.ok(r.optional_reports.every(x=>x.checkout.endsWith('&ref=flashloan') && x.requires_approval));
});
test('premium rounded up to an atomic unit and live changes honored',async()=>{
  const tiny=await preflight({...input,amount:'0.000001'},fake());
  assert.equal(tiny.premium_estimate,'0.000001');
  assert.equal(tiny.repayment_atomic,'2');
  for(const bps of [0,1,17]) {
    const r=await preflight(input,fake({values:{'074b2e43':bps}}));
    assert.equal(r.premium_estimate,String(bps));
  }
});
for(const [flag,why] of [[1n<<60n,'paused'],[1n<<56n,'inactive'],[1n<<63n,'flash_loan_disabled']])
  test('no quote if '+why,async()=>{
    const env=fake({values:{c44b11f7:config^flag}}),r=await preflight(opts,env);
    assert.deepEqual(r.reasons,[why]);
    assert.equal(r.status,'blocked');
    assert.equal(env.log.length,3);
    assert.equal(r.report,undefined);
  });
for(const sig of ['6fb07f96','70a08231','18160ddd'])test('independent limit '+sig,async()=>{
  const env=fake({values:{[sig]:value-1n}}),r=await preflight(opts,env);
  assert.equal(r.shortfall,'0.000001');
  assert.equal(r.status,'blocked');
  assert.equal(env.log.length,3);
  assert.deepEqual(r.optional_reports,[]);
});
test('inconsistent, missing, stale, duplicate, malformed or reorged RPC data fails closed',async()=>{
  for(const o of [{chain:'0x1'},{block:{timestamp:hex(now-31)}},{block:{timestamp:hex(now+6)}},
    {end:{hash:'0x'+'a'.repeat(64)}},{change:a=>a.pop()},{change:a=>a[0].id=a[1].id},
    {change:a=>a[0].error={}},{values:{'074b2e43':10001}},{values:{'026b1d5f':1}},
    {values:{'313ce567':7}},{values:{cff027d9:1}},{change:a=>{if(a.length===8)a[0].result='0x'}}]){
    const env=fake(o);
    await assert.rejects(preflight(opts,env));
    assert.ok(!env.log.some(([u])=>u.startsWith(origin)));
  }
  await assert.rejects(preflight(input,{...fake(),rpc:'http://example.com'}));
});
test('unsigned quotes use exactly one report and send only a public target',async()=>{
  for(const product of ['token_check','token_risk','evm_screen']){
    const env=fake({quote:payment(product)}),r=await preflight({...opts,product},env);
    assert.equal(r.report.status,'quote_only');
    assert.equal(r.report.price_usdc,'0.10');
    assert.equal(r.report.matches_pinned_recipient,true);
    assert.equal(r.spent_usdc,'0');
    assert.equal(env.log.length,4);
    const [url,request]=env.log.at(-1);
    assert.equal(url,origin+'/api/x402/'+product+'?'+(product==='evm_screen'?'evm_address':'token')+'='+target);
    assert.equal(request.method,'GET');
    assert.equal(request.headers,undefined);
    assert.equal(request.body,undefined);
  }
});
test('no fallback, retry, payment or checkout link on failure or changed terms',async()=>{
  for(const response of [new Response(null,{status:503}),new Response(null,{status:402}),new Response(),
    payment('other'),...[{amount:'99999'},{amount:'100001'},{network:'eip155:1'},{scheme:'other'},
      {asset:target},{payTo:target},{payTo:'0x'+'0'.repeat(40)}].map(c=>payment('token_check',c))]){
    const env=fake({quote:response}),r=await preflight(opts,env);
    assert.equal(r.report.status,'unavailable');
    assert.deepEqual(r.optional_reports,[]);
    assert.equal(r.report.request_url,undefined);
    assert.equal(env.log.length,4);
  }
  const late=await preflight(opts,fake({delay:31}));
  assert.equal(late.status,'unknown');
  assert.equal(late.report.status,'unavailable');
  await assert.rejects(quote('other',target,fake().request));
});

test('temporary RPC lag retries only the pinned read at the identical height',async()=>{
  let first=true;
  const env=fake({change:a=>{
    if (first && a.length===8) {
      first=false;
      delete a[0].result;
      a[0].error={code:-32000,message:'block not found: 0x5'};
    }
  }});
  const r=await preflight(opts,env);
  assert.equal(r.report.status,'quote_only');
  assert.equal(env.log.length,5);
  assert.equal(env.log[1][1].body,env.log[2][1].body);
  assert.equal(env.log.filter(([u])=>u.startsWith(origin)).length,1);
});
