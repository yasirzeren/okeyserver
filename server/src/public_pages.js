'use strict';
const { APP_ADS_TEXT } = require('./admob_config');
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const shell=(title,body)=>'<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+' · Bunny 101</title><style>body{font:17px system-ui;background:#10392e;color:#fff;margin:0;padding:24px}main{max-width:680px;margin:24px auto}a{color:#e6c475}label{display:block;margin:14px 0}input{box-sizing:border-box;width:100%;font:inherit;padding:12px;border:1px solid #c6a25c;border-radius:8px}button{font:inherit;padding:12px 20px;background:#c6a25c;color:#10392e;border:0;border-radius:8px}h1{font-size:28px}p{line-height:1.5}</style><main><h1>'+escape(title)+'</h1>'+body+'</main></html>';
function send(res,status,html) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"});res.end(html);
}
function deletionPage(message='') {
  return shell('Bunny 101 hesabını sil',`<p>Hesabın, giriş bilgilerin ve arkadaş bağlantıların kaldırılır. Havuç bakiyene erişim sona erer. Havuç ve maç tutarlılığı kayıtları iç hesap kimliğiyle tutulur; bunlar tamamen anonim değildir ve mevcut sürümde otomatik süreli silme uygulanmaz.</p>${message?'<p role="alert">'+escape(message)+'</p>':''}<form method="post" action="/account-deletion"><label>E-posta<input name="email" type="email" required maxlength="254" autocomplete="username"></label><label>Şifre<input name="password" type="password" required maxlength="128" autocomplete="current-password"></label><label>Onaylamak için SİL yaz<input name="confirmation" required autocomplete="off" pattern="SİL"></label><button type="submit">Hesabımı kalıcı olarak sil</button></form><p><a href="/privacy">Gizlilik bilgileri</a></p>`);
}
function privacyPage() {
  const contact=process.env.BUNNY_SUPPORT_EMAIL || 'zerenabdullahyasir@gmail.com';
  return shell('Bunny 101 gizlilik bilgileri',`<p>Bunny 101 hesap açarken e-posta adresini ve oyuncu adını, giriş için ise tek yönlü türetilmiş şifre doğrulama bilgisini tutar. Şifreler düz metin olarak saklanmaz.</p><p>Online oyun için masa, puan, havuç hareketleri, arkadaşlık, davet ve süreli veya sınırsız emoji envanteri bilgileri işlenir. Sohbet oyun hizmeti ve topluluk güvenliği için kullanılır. Topluluk kuralları kabulü, engellenen oyuncular ve uygunsuz içerik bildirimleri hesapla ilişkilendirilir. Bildirimdeki mesaj, oyuncular ve oda bilgisi yalnız yöneticilerin incelemesine sunulur; yeni mesajlar temel bir otomatik içerik filtresinden geçer. Cihazda oturum, tema, ses ve son oyun tercihleri saklanır.</p><p>Sunucu Render, hesap veritabanı Neon üzerinde çalışır. Şifre sıfırlama e-postaları Brevo üzerinden gönderilir. Bu hizmetler bağlantı ve işletim kayıtları da işleyebilir.</p><p>Ödüllü reklamlar geliştirici tarafından yapılandırıldığında isteğe bağlı Google AdMob SDK'sı kullanılır; yapılandırılmadığında reklamlar kapalıdır. Reklamı seçersen Google ve reklam iş ortakları IP adresi, cihaz ve reklam tanımlayıcıları, uygulama etkileşimleri ve tanılama verilerini reklam sunumu ve sahtekârlığı önlemek için işleyebilir. Gerekli bölgelerde reklam yüklenmeden önce gizlilik tercihleri alınır. Ayrıntılar için <a href="https://policies.google.com/privacy">Google gizlilik politikasına</a> bakabilirsin. Sunucu, ödülü doğrulamak için hesabına bağlı rastgele işlem referansını Google'a iletir; bu referans anonim veri değildir. Sunucuda reklam işlem kimliği, günlük hak kullanımı ve ödül sonucu saklanır.</p><p>Havuçlar oyun içi sanal birimdir. Bu sürümde satın alma, gerçek paraya çevirme ve para çekme özelliği yoktur. Market emojileri 1.000 havuç karşılığında 3 gün veya 50.000 havuç karşılığında sınırsız kullanılabilir. Emoji için iki doğrulanmış ödüllü reklam 3 günlük kullanım verir.</p><p>Hesabını uygulamadaki Hesap bölümünden veya <a href="/account-deletion">bu sayfadan</a> silebilirsin. Hesap silinince iletişim ve giriş bilgileri kaldırılır, oturumlar kapatılır, arkadaş bağlantıları ve market envanteri ile reklam işlem kayıtları silinir. Topluluk kuralları kabulü, engelleme ve hesabınla ilişkili bildirim kayıtları da silinir. Havuç hareketleri, maç mutabakatı ve hesap silme durumu iç hesap kimliğiyle tutulmaya devam eder; bunlar tamamen anonim veri değildir. Hesabın açıkken hesap ve envanter bilgileri hizmeti sunmak için saklanır. Silme sonrasında kalan tutarlılık kayıtları için mevcut sürümde otomatik süreli silme bulunmaz. Hizmet sağlayıcıların işletim kayıtları ve yedekleri kendi saklama süreçlerine tabidir. Veri taleplerini aşağıdaki destek adresine iletebilirsin.</p>${contact?'<p>İletişim: <a href="mailto:'+escape(contact)+'">'+escape(contact)+'</a></p>':'<p>Yayın öncesinde geliştirici iletişim bilgisi ve veri saklama süreleri tamamlanmalıdır. Bu metin henüz mağaza gönderimi için onaylanmamış teknik taslaktır.</p>'}`);
}
function supportPage() {
  const contact = process.env.BUNNY_SUPPORT_EMAIL || 'zerenabdullahyasir@gmail.com';
  return shell('Bunny 101 destek', '<p>Hesap, giriş, oyun veya havuç işlemleriyle ilgili destek için <a href="mailto:' + escape(contact) + '">' + escape(contact) + '</a> adresine yazabilirsin. Şifreni veya e-postana gelen doğrulama kodunu paylaşma.</p><p>Sorununu açıklarken oyuncu kimliğini ve yaklaşık işlem zamanını ekleyebilirsin.</p><p><a href="/privacy">Gizlilik bilgileri</a> · <a href="/account-deletion">Hesabımı sil</a></p>');
}
const attempts=new Map();
const interval=setInterval(()=>attempts.clear(),60000);interval.unref();
async function publicPage(req,res,lifecycle) {
  const path=req.url?.split('?')[0];
  if(path==='/app-ads.txt') {
    if(!['GET','HEAD'].includes(req.method)) {res.writeHead(405,{'Allow':'GET, HEAD'});res.end();return true;}
    res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'public, max-age=3600','X-Content-Type-Options':'nosniff'});
    res.end(req.method==='HEAD'?undefined:APP_ADS_TEXT);return true;
  }
  if(path==='/support' && ['GET','HEAD'].includes(req.method)) {send(res,200,req.method==='HEAD'?'':supportPage());return true;}
  if(path==='/privacy' && req.method==='GET') {send(res,200,privacyPage());return true;}
  if(path!=='/account-deletion') return false;
  if(req.method==='GET') {send(res,200,deletionPage());return true;}
  if(req.method!=='POST') {res.writeHead(405,{'Allow':'GET, POST'});res.end();return true;}
  const address=req.socket.remoteAddress??'unknown';const count=attempts.get(address)??0;
  if(count>=8 || (!attempts.has(address)&&attempts.size>=5000)) {send(res,429,deletionPage('Çok fazla deneme. Bir dakika sonra tekrar dene.'));return true;}
  attempts.set(address,count+1);
  if(!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {send(res,415,deletionPage('Geçersiz istek.'));return true;}
  const chunks=[];let length=0;
  for await(const chunk of req) {length+=chunk.length;if(length>4096) {send(res,413,deletionPage('İstek çok büyük.'));return true;}chunks.push(chunk);}
  const form=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  const result=lifecycle ? await lifecycle.removeWithCredentials(form.get('email'),form.get('password'),form.get('confirmation')) : {ok:false,message:'Hesap hizmeti kullanılamıyor.'};
  send(res,result.ok?200:400,result.ok?shell('Hesabın silindi','<p>Hesabına ait giriş ve iletişim bilgileri kaldırıldı.</p>'):deletionPage(result.message));return true;
}
module.exports={publicPage,deletionPage,privacyPage,supportPage};
