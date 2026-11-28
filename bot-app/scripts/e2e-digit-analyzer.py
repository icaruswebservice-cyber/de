# Prueba E2E del Digit Analyzer con Playwright (python). Usa un WebSocket SIMULADO solo para verificar la UI sin red.
# Uso: (cd public && python3 -m http.server 8765 &) && mkdir -p /tmp/shots && python3 scripts/e2e-digit-analyzer.py /tmp/shots
import asyncio, json, sys
from playwright.async_api import async_playwright
MOCK = r"""
(() => {
  // SOLO PRUEBA E2E: servidor WS simulado para verificar la UI sin red. No es parte del producto.
  let seed = 12345; const rnd = () => (seed = (seed*1664525+1013904223)%4294967296)/4294967296;
  window.__sent = [];
  class FakeWS {
    constructor(url){ this.url=url; this.readyState=0; window.__ws=this; setTimeout(()=>{this.readyState=1; this.onopen&&this.onopen();},20); }
    send(raw){ const m=JSON.parse(raw); window.__sent.push(m); const r=(o)=>setTimeout(()=>this.onmessage({data:JSON.stringify(Object.assign({req_id:m.req_id},o))}),5);
      if(m.active_symbols) r({msg_type:'active_symbols',active_symbols:[{symbol:'R_100',display_name:'Volatility 100 Index',market:'synthetic_index'},{symbol:'R_50',display_name:'Volatility 50 Index',market:'synthetic_index'}]});
      else if(m.ticks_history){ const n=m.count, end=m.end==='latest'?1700000000:m.end; const times=[],prices=[]; for(let i=0;i<n;i++){times.push(end-(n-i));prices.push(Number((1000+rnd()*10).toFixed(2)));} r({msg_type:'history',history:{times,prices},pip_size:2}); }
      else if(m.ticks){ r({msg_type:'tick',subscription:{id:'sub1'},tick:{symbol:m.ticks,epoch:1700000001,quote:1005.30,pip_size:2}}); let e=1700000002; this._iv=setInterval(()=>this.onmessage({data:JSON.stringify({msg_type:'tick',tick:{symbol:m.ticks,epoch:e++,quote:Number((1000+rnd()*10).toFixed(2)),pip_size:2}})}),150); }
      else if(m.proposal){ const pay={DIGITMATCH:9.6,DIGITEVEN:1.95,DIGITODD:1.93}[m.contract_type]*m.amount; if(m.contract_type!=='DIGITMATCH'&&m.barrier!==undefined) return r({error:{code:'X',message:'barrier no permitido'}}); r({msg_type:'proposal',proposal:{ask_price:m.amount,payout:pay}}); }
      else if(m.forget) r({msg_type:'forget'});
    }
    close(){ clearInterval(this._iv); this.readyState=3; }
  }
  window.WebSocket = FakeWS;
})();
"""
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for name,vp in [('mobile',{'width':390,'height':844}),('desktop',{'width':1280,'height':900})]:
            ctx = await b.new_context(viewport=vp, device_scale_factor=1)
            page = await ctx.new_page()
            errs=[]
            page.on('pageerror', lambda e: errs.append(str(e)))
            page.on('console', lambda m: errs.append(m.text) if m.type=='error' and 'net::' not in m.text and 'Failed to load' not in m.text else None)
            await page.route('**/*', lambda route: route.continue_() if route.request.url.startswith('http://localhost:8765') else route.abort())
            await page.add_init_script(MOCK)
            await page.goto('http://localhost:8765/home.html')
            await page.wait_for_timeout(500)
            await page.evaluate("document.getElementById('digitAnalyzerRow').click()")
            await page.wait_for_timeout(300)
            await page.screenshot(path=f'{sys.argv[1]}/{name}-off.png')
            await page.evaluate("(()=>{const s=document.getElementById('daSwitch');s.checked=true;s.dispatchEvent(new Event('change',{bubbles:true}))})()")
            await page.wait_for_timeout(3500)
            txt = await page.inner_text('#daBody')
            print(name, 'TEXT:', txt[:700].replace('\n',' | '))
            await page.screenshot(path=f'{sys.argv[1]}/{name}-digits.png', full_page=False)
            for tab in ['parity','quotes','sim']:
                await page.evaluate(f"document.querySelector('[data-tab={tab}]').click()")
                await page.wait_for_timeout(1500)
                if tab=='sim':
                    await page.evaluate("document.getElementById('smPayout').value='9.6';document.getElementById('smPayout').dispatchEvent(new Event('change',{bubbles:true}))")
                    await page.wait_for_timeout(300)
                    await page.evaluate("document.getElementById('smCompare').click()")
                    await page.wait_for_timeout(3000)
                await page.evaluate("document.getElementById('daPanel').scrollTop=520"); await page.screenshot(path=f'{sys.argv[1]}/{name}-{tab}.png')
            overflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth")
            print(name,'h-overflow:',overflow,'errors:',errs)
            sent = await page.evaluate("window.__sent.filter(m=>m.proposal).map(m=>[m.contract_type,m.barrier,m.underlying_symbol,m.duration,m.duration_unit])")
            print(name,'proposals sample:',sent[:6])
            await ctx.close()
        await b.close()
asyncio.run(main())
