import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Kredensial tidak disimpan di source code. Atur ALFA_API_KEY di environment hosting.
const apiKey = process.env.ALFA_API_KEY || '';
const ALFA_HEADERS = {
  ...(apiKey ? { 'Api-Key': apiKey, 'x-api-key': apiKey } : {}),
  'App-Name': 'CEXP-CLOUD',
  'Platform': 'ANDROID',
  'User-Agent': 'Mozilla/5.0 (Linux; Android 11; Mobile) AppleWebKit/537.36 Chrome/114.0.0.0 Mobile Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml'
};
const mutasiCache = new Map();
const CACHE_TTL = 60_000;
const cleanText = (html='') => html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const number = value => Number.parseFloat(String(value ?? '').replace(/,/g,'')) || 0;
function cacheGet(key) { const v=mutasiCache.get(key); if(!v) return null; if(Date.now()-v.time>CACHE_TTL){mutasiCache.delete(key);return null;} return v.data; }
function cacheSet(key,data){ if(mutasiCache.size>1500) mutasiCache.clear(); mutasiCache.set(key,{time:Date.now(),data}); }
async function fetchMutasiData(storeId,dateSo,plu,stockFisik=0){
  const cacheKey=`${storeId.trim().toUpperCase()}_${dateSo}_${plu.trim()}_${stockFisik}`;
  const cached=cacheGet(cacheKey); if(cached) return cached;
  if(!apiKey) return {plu,stockOh:stockFisik,plusMinus:0,found:false,error:'ALFA_API_KEY belum diatur pada environment server'};
  const url=`https://app.alfastore.co.id/prd/api/rpt/laporan/laporan_posisi_mutasi_per_plu?storeId=${encodeURIComponent(storeId.trim().toUpperCase())}&periode1=${encodeURIComponent(dateSo)}&periode2=${encodeURIComponent(dateSo)}&plu=${encodeURIComponent(plu.trim())}`;
  try {
    const res=await fetch(url,{headers:ALFA_HEADERS,signal:AbortSignal.timeout(25000)});
    if(!res.ok) return {plu,stockOh:stockFisik,plusMinus:0,found:false,error:`HTTP ${res.status}`};
    const html=await res.text(); const tbody=html.match(/<table class="datatable"[^>]*>[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
    if(!tbody) return {plu,stockOh:stockFisik,plusMinus:0,found:false};
    for(const tr of tbody[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)){
      const tds=[...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>cleanText(m[1]));
      if(tds.length>=10 && tds[1]===plu.trim()){
        const koreksi=number(tds[7]), saldo=number(tds[8]);
        const stockOh=koreksi!==0?saldo-koreksi:saldo;
        const result={plu,tgl:tds[0],namaProduct:tds[2],saldoAwal:number(tds[3]),receipt:number(tds[4]),return:number(tds[5]),sales:number(tds[6]),koreksi,saldo,selisi:number(tds[9]),stockOh,plusMinus:stockFisik-stockOh,found:true};
        cacheSet(cacheKey,result); return result;
      }
    }
    const result={plu,stockOh:stockFisik,plusMinus:0,found:false}; cacheSet(cacheKey,result); return result;
  } catch(err){ return {plu,stockOh:stockFisik,plusMinus:0,found:false,error:err.message}; }
}
async function runConcurrent(items,limit,fn){const out=new Array(items.length);let i=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(i<items.length){const n=i++;out[n]=await fn(items[n]);}}));return out;}
app.get('/api/health',(_req,res)=>res.json({status:'ok',time:new Date().toISOString(),wibTime:new Date().toLocaleString('id-ID',{timeZone:'Asia/Jakarta'}),apiKeyConfigured:Boolean(apiKey)}));
app.get('/api/prosentase-so',async(req,res)=>{
 try{
  const storeId=String(req.query.storeId||'').trim().toUpperCase(), dateSo=String(req.query.dateSo||'').trim();
  if(!storeId||!dateSo) return res.status(400).json({error:'storeId dan dateSo wajib diisi'});
  if(!/^\d{2}-\d{2}-\d{4}$/.test(dateSo)) return res.status(400).json({error:'Format tanggal harus DD-MM-YYYY'});
  if(!apiKey) return res.status(503).json({error:'Kredensial API belum dikonfigurasi di server.'});
  const url=`https://app.alfastore.co.id/prd/api/rpt/laporan_so/prosentase_so?storeId=${encodeURIComponent(storeId)}&dateSo=${encodeURIComponent(dateSo)}`;
  const response=await fetch(url,{headers:ALFA_HEADERS,signal:AbortSignal.timeout(30000)});
  if(!response.ok) return res.status(response.status).json({error:`Gagal mengambil data server sumber (HTTP ${response.status})`});
  const html=await response.text();
  const match=(pattern)=>html.match(pattern);
  const mReport=match(/Report<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mToko=match(/Toko<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mTokoSub=match(/<\/tr>\s*<tr>\s*<td>(?:&nbsp;|\s*)<\/td>\s*<td[^>]*>(?:&nbsp;|\s*)<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mTanggalSo=match(/Tanggal SO<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mTanggalCetak=match(/Tanggal Cetak<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mJenisSo=match(/Jenis SO<\/td>\s*<td[^>]*>:<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mTotalSo=match(/Total Item SO<\/td>\s*<td[^>]*>[:\s]*<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mTotalSelisih=match(/Total Item Selisih<\/td>\s*<td[^>]*>[:\s]*<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const mPersen=match(/Persentasi Ketidaksesuaian SO<\/td>\s*<td[^>]*>[:\s]*<\/td>\s*<td[^>]*>(.*?)<\/td>/i);
  const items=[]; let grandTotalSelisihRupiah=0;
  const tbody=html.match(/<table class="datatable"[^>]*>[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/i);
  if(tbody) for(const row of tbody[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)){
    const content=row[1];
    if(content.includes('TOTAL')||content.includes('border-top: 1px solid black')){const vals=content.match(/<td[^>]*class="numeric_text"[^>]*>[\s\S]*?<\/td>/gi);if(vals?.length>=2)grandTotalSelisihRupiah=number(cleanText(vals.at(-1)));continue;}
    const tds=[...content.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>cleanText(m[1]));
    if(tds.length>=8){const stockFisik=number(tds[6]);items.push({no:items.length+1,originalIndex:items.length,plu:tds[0],namaBarang:tds[1],conv1:tds[2],conv2:tds[3],subdept:tds[4],rack:tds[5],stockFisik,stockOhToko:stockFisik,plusMinus:0,selisihRupiah:number(tds[7]),selisihRupiahRaw:tds[7],hasMutasi:false});}
  }
  const withDiff=items.filter(x=>x.selisihRupiah!==0);
  await runConcurrent(withDiff,8,async item=>{const m=await fetchMutasiData(storeId,dateSo,item.plu,item.stockFisik);if(m.found){item.stockOhToko=m.stockOh;item.plusMinus=m.plusMinus;item.hasMutasi=true;item.mutasiDetail=m;}else item.mutasiError=m.error||'Data mutasi tidak ditemukan';});
  const totalItemSo=mTotalSo?parseInt(cleanText(mTotalSo[1]),10)||items.length:items.length;
  const totalItemSelisih=mTotalSelisih?parseInt(cleanText(mTotalSelisih[1]),10)||withDiff.length:withDiff.length;
  res.json({report:mReport?cleanText(mReport[1]):'PROSENTASE STOCK OPNAME',storeId,storeName:mToko?cleanText(mToko[1]):'',storeSubname:mTokoSub?cleanText(mTokoSub[1]):'',tanggalSo:mTanggalSo?cleanText(mTanggalSo[1]):dateSo,tanggalCetak:mTanggalCetak?cleanText(mTanggalCetak[1]):'',jenisSo:mJenisSo?cleanText(mJenisSo[1]):'SO REGULAR TOKO',totalItemSo,totalItemSelisih,persentaseKetidaksesuaian:mPersen?cleanText(mPersen[1]):totalItemSo?`${(totalItemSelisih/totalItemSo*100).toFixed(2)} %`:'0.00 %',grandTotalSelisihRupiah,items});
 }catch(err){console.error(err);res.status(500).json({error:err.message||'Terjadi kesalahan server'});}
});
app.get('/api/mutasi-plu',async(req,res)=>{const storeId=String(req.query.storeId||'').trim().toUpperCase(),dateSo=String(req.query.dateSo||'').trim(),plu=String(req.query.plu||'').trim(),stockFisik=Number(req.query.stockFisik||0);if(!storeId||!dateSo||!plu)return res.status(400).json({error:'storeId, dateSo, dan plu wajib diisi'});res.json(await fetchMutasiData(storeId,dateSo,plu,stockFisik));});
app.post('/api/batch-mutasi',async(req,res)=>{try{const {storeId,dateSo,items}=req.body||{};if(!storeId||!dateSo||!Array.isArray(items))return res.status(400).json({error:'Format data tidak valid'});if(items.length>500)return res.status(400).json({error:'Maksimal 500 item per permintaan'});const rows=await runConcurrent(items,10,x=>fetchMutasiData(storeId,dateSo,x.plu,Number(x.stockFisik||0)));res.json(Object.fromEntries(rows.map(x=>[x.plu,x])));}catch(err){res.status(500).json({error:err.message});}});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
// Vercel mengimpor app sebagai serverless function; lokal menjalankan listener biasa.
if (!process.env.VERCEL) {
  app.listen(PORT, '0.0.0.0', () => console.log(`SO Cetak Selisih berjalan di port ${PORT}`));
}

export default app;
