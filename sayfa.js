// Telefon sayfasının yüzü: düğmeler, IndexedDB deposu. Mantık istemci.js'de, şifre zarf.js'de.
// Özel anahtar IndexedDB'de çıkarılamaz CryptoKey olarak durur (sayfa bile dışarı veremez).
import { Istemci } from "./istemci.js";
import { cihazAnahtariUret, cihazMetni, aracMetniCoz, aracMetni, parmak, parmakYazi, GONDEREN } from "./zarf.js";

const $ = (id) => document.getElementById(id);

function idbDeposu() {
  const ac = new Promise((coz, red) => {
    const r = indexedDB.open("nova-uzak", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("ayar");
    r.onsuccess = () => coz(r.result);
    r.onerror = () => red(r.error);
  });
  const is = (kip, f) =>
    ac.then((db) => new Promise((coz, red) => {
      const t = db.transaction("ayar", kip);
      const q = f(t.objectStore("ayar"));
      t.oncomplete = () => coz(q?.result);
      t.onerror = () => red(t.error);
    }));
  return {
    al: (k) => is("readonly", (s) => s.get(k)),
    koy: (k, v) => is("readwrite", (s) => s.put(v, k)).then(() => undefined),
    sil: (k) => is("readwrite", (s) => s.delete(k)).then(() => undefined),
  };
}

const depo = idbDeposu();
const istemci = new Istemci({ depo });

function uyar(m) {
  $("uyari").textContent = m;
  $("uyari").hidden = !m;
}

function sonucYaz(metin) {
  const li = document.createElement("li");
  li.textContent = `${new Date().toLocaleTimeString("tr-TR")} ${metin}`;
  $("sonuclar").prepend(li);
  while ($("sonuclar").children.length > 20) $("sonuclar").lastChild.remove();
}

function ozet(s) {
  if (s.durum === "red") return `Merkez "araba açmadı (${s.neden})" diyor; bu bilgi doğrulanamaz.`;
  if (s.yanit) {
    const y = s.yanit;
    if (y.durum === "saat" || y.durum === "suresi-doldu") {
      const fark = Math.round((y.saat - Date.now()) / 1000);
      return `${y.durum}: arabanın saati bu telefondan ${Math.abs(fark)} sn ${fark < 0 ? "geride" : "ileride"}.`;
    }
    const cevap = y.cevap ? `: ${y.cevap}` : y.gizli ? " (cevap yalnız arabada söylendi)" : "";
    return `${y.durum}${cevap}`;
  }
  return {
    kuyrukta: "Araba kapalı; sırada bekliyor.",
    gonderildi: "Gönderildi; cevap bekleniyor.",
    "arac-cevrimdisi": "Araba bağlı değil.",
    acilamadi: "Gelen yanıt açılamadı (arabadan gelmemiş); yok sayıldı.",
  }[s.durum] ?? s.durum;
}

async function yokla(id, sonAn) {
  while (Date.now() < sonAn) {
    await new Promise((c) => setTimeout(c, 3000));
    const s = await istemci.yokla(id).catch(() => null);
    if (s && s.durum !== "bekliyor" && (s.son || s.durum === "red")) return sonucYaz(ozet(s));
  }
}

async function gonder(govde, bekle = false) {
  if (!(await istemci.hazirMi())) return uyar("Önce kurulumu tamamla.");
  uyar("");
  try {
    const s = await istemci.gonder(govde, { bekle });
    sonucYaz(ozet(s));
    if (s.durum === "kuyrukta" || s.durum === "gonderildi" || (s.yanit && !s.son)) yokla(s.id, Date.now() + (bekle ? 11 : 2) * 60_000);
    return s;
  } catch (e) {
    uyar(`Gönderilemedi: ${e.message}`);
    return null;
  }
}

function tabloYaz(h) {
  const tb = $("hareketler").tBodies[0];
  tb.replaceChildren();
  for (const [id, metin] of Object.entries(h ?? {})) {
    const tr = tb.insertRow();
    tr.insertCell().textContent = id;
    tr.insertCell().textContent = metin;
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = "Sil";
    b.onclick = async () => tabloYaz((await gonder({ tur: "hareket-sil", hareket: id }))?.yanit?.hareketler);
    tr.insertCell().append(b);
  }
}

async function kurulumuGoster() {
  const [m, a, c] = await Promise.all([depo.al("merkez"), depo.al("arac"), depo.al("cihaz")]);
  if (m) {
    $("adres").value = m.adres ?? "";
    $("belirtec").value = m.belirtec ?? "";
  }
  if (a) {
    $("arac").value = aracMetni(a);
    $("arac-parmak").textContent = parmakYazi(await parmak(a));
  }
  if (c) {
    $("ad").value = c.ad;
    $("cihaz-metni").value = cihazMetni(c.ad, c.acikHam);
    $("cihaz-parmak").textContent = parmakYazi(await parmak(c.acikHam));
  }
  $("kurulum").open = !(await istemci.hazirMi());
}

$("kaydet").onclick = async () => {
  try {
    const adres = $("adres").value.trim();
    if (!/^https:\/\/[^/?#@]+$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(adres.replace(/\/+$/, ""))) throw new Error("adres https:// ile başlamalı");
    await depo.koy("merkez", { adres: adres.replace(/\/+$/, ""), belirtec: $("belirtec").value.trim() });
    if ($("arac").value.trim()) await depo.koy("arac", aracMetniCoz($("arac").value));
    uyar("");
    await kurulumuGoster();
  } catch (e) {
    uyar(`Kaydedilmedi: ${e.message}`);
  }
};

$("anahtar-uret").onclick = async () => {
  const ad = $("ad").value.trim();
  if (!GONDEREN.test(ad)) return uyar("Ad yalnız küçük harf, rakam ve tire olabilir.");
  if ((await depo.al("cihaz")) && !confirm("Yeni anahtar eskisinin yerine geçer; araba yeniden eşleşmeli. Devam?")) return;
  const k = await cihazAnahtariUret(false);
  await depo.koy("cihaz", { ad, ozel: k.ozel, acikHam: k.acikHam });
  await kurulumuGoster();
};

$("gonder").onclick = async () => {
  const metin = $("soz").value.trim();
  if (!metin) return;
  $("gonder").disabled = true;
  const s = await gonder({ tur: "soz", metin }, $("bekle").checked);
  $("gonder").disabled = false;
  if (s) $("soz").value = "";
};
$("hareket-liste").onclick = async () => tabloYaz((await gonder({ tur: "hareket-liste" }))?.yanit?.hareketler);
$("hareket-koy").onclick = async () =>
  tabloYaz((await gonder({ tur: "hareket-koy", hareket: $("hareket-id").value.trim(), metin: $("hareket-metin").value.trim() }))?.yanit?.hareketler);

// Kısayol sayfayı "#soz=..." ile açabilir: söz yalnız kutuya yazılır, göndermek için dokunmak gerekir
// (bir bağlantı tek başına komut veremesin).
const parca = new URLSearchParams(location.hash.slice(1)).get("soz");
if (parca) $("soz").value = parca.slice(0, 300);
history.replaceState(null, "", location.pathname);

if (!globalThis.crypto?.subtle) uyar("Bu tarayıcıda WebCrypto yok (sayfa https:// ile açılmalı).");
navigator.storage?.persist?.().catch(() => {});
kurulumuGoster().catch((e) => uyar(e.message));
