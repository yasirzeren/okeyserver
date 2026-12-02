'use strict';

const COSMETIC_CATEGORIES = Object.freeze(['theme', 'home', 'tile', 'rack', 'frame', 'finish']);

const rows = [
  // Temalar (Varsayılan: Ceviz & Keçe ücretsiz)
  ['theme_forest', 'theme', 'Orman', 'Derin çam yeşili keçe ve sıcak ahşap tonu', 400000],
  ['theme_graphite', 'theme', 'Grafit', 'Modern koyu füme keçe ve gümüş çerçeveler', 550000],
  ['theme_cobalt', 'theme', 'Kobalt Kulüp', 'Kraliyet mavisi masa ve parlak buz şeritler', 750000],
  ['theme_salon', 'theme', 'Bordo Salon', 'Kadife bordo salon keçesi ve gümüş detay', 950000],
  ['theme_rose', 'theme', 'Pembe Bahçe', 'Zarif gül kurusu masa ve pembe-altın kenarlık', 1200000],
  ['theme_lavender', 'theme', 'Lavanta', 'Yumuşak lavanta keçe ve inci beyazı detay', 1500000],
  ['theme_champagne', 'theme', 'Şampanya', 'Lüks şampanya-bronz salon masası', 1800000],

  // Giriş Ekranları (Varsayılan: Klasik kahvehane ücretsiz)
  ['home_aegean', 'home', 'Ege Avlusu', 'Taş avlu ve zeytin dallı güneşli giriş ekranı', 600000],
  ['home_winter', 'home', 'Kış Köşkü', 'Şömine ışığında karlı dağ evi atmosferi', 900000],
  ['home_lavender', 'home', 'Modern Lavanta', 'Yumuşak mor ışıklarla modern salon sahnesi', 1300000],
  ['home_deco', 'home', 'Siyah-Altın Salon', 'Art Deco siyah-altın lüks salon sahnesi', 1800000],

  // Taş Stilleri (Varsayılan: Klasik ücretsiz)
  ['tile_porcelain', 'tile', 'Porselen', 'Parlak beyaz porselen yüzey ve yuvarlak köşe', 400000],
  ['tile_modern', 'tile', 'Modern', 'Mat gümüş-beyaz minimalist sade taş tasarımı', 450000],
  ['tile_ivory_gold', 'tile', 'Fildişi Altın', 'Sıcak krem fildişi yüz ve altın çerçeve', 750000],
  ['tile_marble', 'tile', 'Mermer Taş', 'Zarif mermer damarlı doğal taş dokusu', 1000000],
  ['tile_obsidian', 'tile', 'Obsidyen', 'Koyu antrasit taş ve parlak yüksek kontrastlı sayılar', 1200000],
  ['tile_jade', 'tile', 'Yeşim Taş', 'Cilalı soluk yeşim yüzeyi ve zümrüt kenarlık', 1500000],
  ['tile_royal', 'tile', 'Kraliyet Sedef', 'Sedef parlak yüzey ve çift altın kenar süslemesi', 2000000],

  // Istaka Görünümleri
  ['rack_cherry', 'rack', 'Kiraz Ağacı', 'Sıcak kızıl kiraz ağacı ve bakır kenarlı ıstaka', 450000],
  ['rack_ebony', 'rack', 'Abanoz Istaka', 'Koyu abanoz gövde ve parlak pirinç raylar', 650000],
  ['rack_marble', 'rack', 'Mermer Istaka', 'Krem mermer damarlı doku ve şampanya altın şerit', 1000000],
  ['rack_jade', 'rack', 'Yeşim & Altın', 'Zümrüt yeşim lake kaplama ve altın çıta', 1400000],
  ['rack_obsidian_gold', 'rack', 'Siyah Pirinç', 'Geometrik elmas desenli siyah-pirinç özel ıstaka', 1700000],
  ['rack_royal_pearl', 'rack', 'Kraliyet Sedef', 'Sedef mozaik yüzeyli ve altın armalı özel ıstaka', 2000000],

  // Profil Çerçeveleri
  ['frame_emerald', 'frame', 'Zümrüt Hale', 'Zümrüt-altın çift şeritli parlak profil çerçevesi', 400000],
  ['frame_gold_crown', 'frame', 'Altın Taç', 'Taç rozetli parlak altın profil çerçevesi', 700000],
  ['frame_ruby', 'frame', 'Yakut Şerit', 'Yakut kırmızı ışıltılı şerit çerçeve', 1000000],
  ['frame_diamond', 'frame', 'Elmas Işıltı', 'Kristal platin parıltılı elmas çerçeve', 1400000],
  ['frame_bunny_crest', 'frame', 'Altın Tavşan', 'Özel altın tavşan kulaklı arma çerçevesi', 1600000],
  ['frame_imperial', 'frame', 'İmparatorluk', 'Taç ve çift kristal ışıklı kraliyet çerçevesi', 2000000],

  // El Bitiş Efektleri
  ['finish_confetti', 'finish', 'Konfeti Yağmuru', 'El bitişinde renkli kutlama konfetileri', 500000],
  ['finish_sakura', 'finish', 'Bahar Yaprakları', 'Uçuşan pembe-altın çiçek yaprakları', 800000],
  ['finish_gold_burst', 'finish', 'Altın Şölen', 'Yıldız patlaması ve altın kıvılcım halesi', 1200000],
  ['finish_aurora', 'finish', 'Kuzey Işıkları', 'Zümrüt ve mor aurora dalgalı bitiş efekti', 1600000],
  ['finish_royal_fireworks', 'finish', 'Kraliyet Fişeği', 'Çok katmanlı havai fişek ve altın yıldız yağmuru', 2000000],
];

const COSMETICS = Object.freeze(rows.map(([id, category, name, description, priceCarrots]) => Object.freeze({
  id, category, name, description, priceCarrots,
})));

const cosmeticById = (id) => COSMETICS.find((item) => item.id === id);

module.exports = { COSMETIC_CATEGORIES, COSMETICS, cosmeticById };
