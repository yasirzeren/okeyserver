'use strict';

const COSMETIC_CATEGORIES = Object.freeze(['theme', 'home', 'tile', 'rack', 'frame', 'finish']);

const rows = [
  // Temalar (Varsayılan: Ceviz & Keçe ücretsiz, diğerleri 1/4 indirimli)
  ['theme_default', 'theme', 'Ceviz & Keçe', 'Klasik ceviz ahşap ve yeşil keçe masa', 0, true],
  ['theme_forest', 'theme', 'Orman', 'Derin çam yeşili keçe ve sıcak ahşap tonu', 300000, false],
  ['theme_graphite', 'theme', 'Grafit', 'Modern koyu füme keçe ve gümüş çerçeveler', 412500, false],
  ['theme_cobalt', 'theme', 'Kobalt Kulüp', 'Kraliyet mavisi masa ve parlak buz şeritler', 562500, false],
  ['theme_salon', 'theme', 'Bordo Salon', 'Kadife bordo salon keçesi ve gümüş detay', 712500, false],
  ['theme_rose', 'theme', 'Pembe Bahçe', 'Zarif gül kurusu masa ve pembe-altın kenarlık', 900000, false],
  ['theme_lavender', 'theme', 'Lavanta', 'Yumuşak lavanta keçe ve inci beyazı detay', 1125000, false],
  ['theme_champagne', 'theme', 'Şampanya', 'Lüks şampanya-bronz salon masası', 1350000, false],

  // Giriş Ekranları (Varsayılan: Klasik kahvehane ücretsiz)
  ['home_default', 'home', 'Klasik Kahvehane', 'Sıcak klasik kahvehane giriş ekranı', 0, true],
  ['home_aegean', 'home', 'Ege Avlusu', 'Taş avlu ve zeytin dallı güneşli giriş ekranı', 450000, false],
  ['home_winter', 'home', 'Kış Köşkü', 'Şömine ışığında karlı dağ evi atmosferi', 675000, false],
  ['home_lavender', 'home', 'Modern Lavanta', 'Yumuşak mor ışıklarla modern salon sahnesi', 975000, false],
  ['home_deco', 'home', 'Siyah-Altın Salon', 'Art Deco siyah-altın lüks salon sahnesi', 1350000, false],

  // Taş Stilleri (Varsayılan: Klasik ücretsiz)
  ['tile_default', 'tile', 'Klasik Taş', 'Geleneksel krem yüzeyli klasik okey taşları', 0, true],
  ['tile_porcelain', 'tile', 'Porselen', 'Parlak beyaz porselen yüzey ve yuvarlak köşe', 300000, false],
  ['tile_modern', 'tile', 'Modern', 'Mat gümüş-beyaz minimalist sade taş tasarımı', 337500, false],
  ['tile_ivory_gold', 'tile', 'Fildişi Altın', 'Sıcak krem fildişi yüz ve altın çerçeve', 562500, false],
  ['tile_marble', 'tile', 'Mermer Taş', 'Zarif mermer damarlı doğal taş dokusu', 750000, false],
  ['tile_obsidian', 'tile', 'Obsidyen', 'Koyu antrasit taş ve parlak yüksek kontrastlı sayılar', 900000, false],
  ['tile_jade', 'tile', 'Yeşim Taş', 'Cilalı soluk yeşim yüzeyi ve zümrüt kenarlık', 1125000, false],
  ['tile_royal', 'tile', 'Kraliyet Sedef', 'Sedef parlak yüzey ve çift altın kenar süslemesi', 1500000, false],

  // Istaka Görünümleri
  ['rack_default', 'rack', 'Tema Istakası', 'Seçili masa temasına uyumlu standart ıstaka', 0, true],
  ['rack_cherry', 'rack', 'Kiraz Ağacı', 'Sıcak kızıl kiraz ağacı ve bakır kenarlı ıstaka', 337500, false],
  ['rack_ebony', 'rack', 'Abanoz Istaka', 'Koyu abanoz gövde ve parlak pirinç raylar', 487500, false],
  ['rack_marble', 'rack', 'Mermer Istaka', 'Krem mermer damarlı doku ve şampanya altın şerit', 750000, false],
  ['rack_jade', 'rack', 'Yeşim & Altın', 'Zümrüt yeşim lake kaplama ve altın çıta', 1050000, false],
  ['rack_obsidian_gold', 'rack', 'Siyah Pirinç', 'Geometrik elmas desenli siyah-pirinç özel ıstaka', 1275000, false],
  ['rack_royal_pearl', 'rack', 'Kraliyet Sedef', 'Sedef mozaik yüzeyli ve altın armalı özel ıstaka', 1500000, false],

  // Profil Çerçeveleri
  ['frame_default', 'frame', 'Standart Çerçeve', 'Sade klasik oyuncu profil çerçevesi', 0, true],
  ['frame_emerald', 'frame', 'Zümrüt Hale', 'Zümrüt-altın çift şeritli parlak profil çerçevesi', 300000, false],
  ['frame_gold_crown', 'frame', 'Altın Taç', 'Taç rozetli parlak altın profil çerçevesi', 525000, false],
  ['frame_ruby', 'frame', 'Yakut Şerit', 'Yakut kırmızı ışıltılı şerit çerçeve', 750000, false],
  ['frame_diamond', 'frame', 'Elmas Işıltı', 'Kristal platin parıltılı elmas çerçeve', 1050000, false],
  ['frame_bunny_crest', 'frame', 'Altın Tavşan', 'Özel altın tavşan kulaklı arma çerçevesi', 1200000, false],
  ['frame_imperial', 'frame', 'İmparatorluk', 'Taç ve çift kristal ışıklı kraliyet çerçevesi', 1500000, false],

  // El Bitiş Efektleri
  ['finish_default', 'finish', 'Altın Halka', 'Klasik altın halka el bitiş efekti', 0, true],
  ['finish_confetti', 'finish', 'Konfeti Yağmuru', 'El bitişinde renkli kutlama konfetileri', 375000, false],
  ['finish_sakura', 'finish', 'Bahar Yaprakları', 'Uçuşan pembe-altın çiçek yaprakları', 600000, false],
  ['finish_gold_burst', 'finish', 'Altın Şölen', 'Yıldız patlaması ve altın kıvılcım halesi', 900000, false],
  ['finish_aurora', 'finish', 'Kuzey Işıkları', 'Zümrüt ve mor aurora dalgalı bitiş efekti', 1200000, false],
  ['finish_royal_fireworks', 'finish', 'Kraliyet Fişeği', 'Çok katmanlı havai fişek ve altın yıldız yağmuru', 1500000, false],
];

const COSMETICS = Object.freeze(rows.map(([id, category, name, description, priceCarrots, isDefault]) => Object.freeze({
  id, category, name, description, priceCarrots, isDefault: Boolean(isDefault),
})));

const cosmeticById = (id) => COSMETICS.find((item) => item.id === id);

module.exports = { COSMETIC_CATEGORIES, COSMETICS, cosmeticById };
