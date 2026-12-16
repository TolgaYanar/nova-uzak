// Telefon (ya da masa) istemcisinin mantığı; sayfadan ve depodan bağımsız. Sayfa (sayfa.js) bunu IndexedDB ile,
// masa istemcisi (araclar/istemci.mjs) ve sınamalar dosya/bellek deposuyla kullanır.
//
// depo: { al(ad), koy(ad, deger), sil(ad) } (hepsi async). Tutulanlar:
//   "merkez": {adres, belirtec}   "arac": Uint8Array (arabanın açık anahtarı)
//   "cihaz": {ad, ozel: CryptoKey (imza), acikHam: Uint8Array}   "sayac": son kullanılan sayaç
//   "bekleyenler": [{id, kY: CryptoKey, son: ms}]  (yanıtı beklenen komutlar; kY tarayıcıda çıkarılamaz)
import { komutMuhurle, yanitAc, sonrakiSayac } from "./zarf.js";

export class Istemci {
  constructor({ depo, fetch: f = (...a) => globalThis.fetch(...a), saat = () => Date.now() }) {
    this.depo = depo;
    this.fetch = f;
    this.saat = saat;
  }

  async hazirMi() {
    const [m, a, c] = await Promise.all([this.depo.al("merkez"), this.depo.al("arac"), this.depo.al("cihaz")]);
    return !!(m?.adres && m?.belirtec && a && c?.ozel);
  }

  async istek(yol, secenek = {}) {
    const m = await this.depo.al("merkez");
    if (!m?.adres) throw new Error("merkez adresi yok");
    const r = await this.fetch(m.adres.replace(/\/+$/, "") + yol, {
      ...secenek,
      headers: { authorization: `Bearer ${m.belirtec}`, ...(secenek.body ? { "content-type": "application/json" } : {}) },
    });
    let j = {};
    try {
      j = await r.json();
    } catch {
      /* boş */
    }
    return { kod: r.status, j };
  }

  /**
   * [govde]: {tur:"soz", metin} | {tur:"hareket", hareket} | {tur:"hareket-liste"} | {tur:"hareket-koy", hareket, metin} | {tur:"hareket-sil", hareket}
   * Döner: {id, durum, son?, yanit?, neden?}. durum: arabanın yanıtındaki durum (tamam, mesgul, …) ya da
   * "red" (araba açmadı), "kuyrukta", "gonderildi", "arac-cevrimdisi", "http-…".
   */
  async gonder(govde, { bekle = false, omur } = {}) {
    const cihaz = await this.depo.al("cihaz");
    const aracAcik = await this.depo.al("arac");
    if (!cihaz?.ozel || !aracAcik) throw new Error("eşleştirme eksik");
    // Sayaç göndermeden ÖNCE saklanır: sayfa kapansa da aynı sayaç bir daha kullanılmaz.
    const sayac = sonrakiSayac(await this.depo.al("sayac"), this.saat());
    await this.depo.koy("sayac", sayac);
    const sure = omur ?? (bekle ? 600 : 60);
    const { zarf, kY } = await komutMuhurle({ cihaz, aracAcik, govde, sayac, zaman: this.saat(), omur: sure });
    const bekleyenler = ((await this.depo.al("bekleyenler")) ?? []).filter((b) => b.son > this.saat());
    bekleyenler.push({ id: zarf.id, kY, son: this.saat() + sure * 1000 + 15 * 60_000 });
    await this.depo.koy("bekleyenler", bekleyenler.slice(-30));
    const { kod, j } = await this.istek("/zarf", { method: "POST", body: JSON.stringify({ zarf, bekle, beklemeSn: sure }) });
    return this.isle(zarf.id, j, kod);
  }

  /** Kuyrukta ya da geç kalan komutun yanıtlarını merkezden alır ve açar (en büyük sıralı yanıt geçerli). */
  async yokla(id) {
    const { kod, j } = await this.istek(`/yanit/${encodeURIComponent(id)}`);
    if (kod !== 200) return { id, durum: `http-${kod}` };
    const cerceveler = j.yanitlar ?? [];
    let enIyi = null;
    for (const c of cerceveler) {
      if (c.tur !== "yanit") continue;
      // Açılamayan (merkezin uydurduğu ya da bozduğu) çerçeve yok sayılır.
      const yanit = await this.ac(id, c.zarf).catch(() => null);
      if (yanit && (!enIyi || yanit.sira > enIyi.yanit.sira)) enIyi = { id, durum: yanit.durum, son: c.son, yanit };
    }
    if (enIyi?.son) await this.unut(id);
    // Açılan (arabadan geldiği kanıtlı) yanıt, merkezin düz "red" bildiriminden önce gelir.
    const red = cerceveler.find((c) => c.tur === "red");
    if (!enIyi && red) return this.isle(id, { durum: "red", neden: red.neden }, 200);
    return enIyi ?? { id, durum: "bekliyor" };
  }

  async isle(id, j, kod) {
    if (j.durum === "yanit") {
      // Açılamayan yanıt arabadan gelmemiştir (merkez uydurmuş ya da bozmuş): güvenilmez, gösterilmez.
      const yanit = await this.ac(id, j.zarf).catch(() => null);
      if (!yanit) return { id, durum: "acilamadi" };
      if (j.son) await this.unut(id);
      return { id, durum: yanit.durum, son: j.son, yanit };
    }
    if (j.durum === "red") {
      // Ret düz gelir: merkez de uydurabilir. Doğrulanmamış sayılır; komutun anahtarı süresi bitene dek saklı kalır
      // (araba sonra gerçek bir yanıt verirse açılabilsin).
      return { id, durum: "red", neden: j.neden, dogrulanmadi: true };
    }
    return { id, durum: j.durum ?? `http-${kod}` };
  }

  async ac(id, zarf) {
    const b = ((await this.depo.al("bekleyenler")) ?? []).find((x) => x.id === id);
    if (!b) throw new Error("bu komutun anahtarı yok");
    const [cihaz, aracAcik] = await Promise.all([this.depo.al("cihaz"), this.depo.al("arac")]);
    return yanitAc({ yanit: zarf, kY: b.kY, id, cihaz, aracAcik });
  }

  async unut(id) {
    const l = (await this.depo.al("bekleyenler")) ?? [];
    await this.depo.koy("bekleyenler", l.filter((b) => b.id !== id));
  }
}

/** Bellekte depo (sınamalar). */
export function bellekDeposu() {
  const m = new Map();
  return { al: async (k) => m.get(k), koy: async (k, v) => void m.set(k, v), sil: async (k) => void m.delete(k) };
}
