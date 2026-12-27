// Собирает новости о «Реале». Запускается на GitHub по расписанию.
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';

// ---------- РАЗДЕЛЫ И ПОИСКОВЫЕ ЗАПРОСЫ (можно менять) ----------
const CATEGORIES = {
  all:      { ru: '"Реал Мадрид"', es: '"Real Madrid"', en: '"Real Madrid"' },
  official: { ru: 'site:realmadrid.com', es: 'site:realmadrid.com', en: 'site:realmadrid.com' },
  matches:  { ru: '"Реал Мадрид" матч', es: '"Real Madrid" partido', en: '"Real Madrid" match' },
  transfer: { ru: '"Реал Мадрид" трансфер', es: '"Real Madrid" fichaje', en: '"Real Madrid" transfer' },
  players:  { ru: '"Реал Мадрид" Мбаппе OR Винисиус OR Беллингем OR Вальверде', es: '"Real Madrid" Mbappé OR Vinicius OR Bellingham OR Valverde', en: '"Real Madrid" Mbappe OR Vinicius OR Bellingham OR Valverde' },
  staff:    { ru: '"Реал Мадрид" тренер OR Моуринью OR штаб', es: '"Real Madrid" entrenador OR Mourinho', en: '"Real Madrid" coach OR Mourinho' },
  club:     { ru: '"Реал Мадрид" Перес OR президент OR клуб', es: '"Real Madrid" Florentino Pérez OR club', en: '"Real Madrid" Florentino Perez OR board' },
  stadium:  { ru: '"Бернабеу"', es: '"Bernabéu" estadio', en: '"Bernabeu" stadium' },
  youth:    { ru: '"Реал Мадрид" Кастилья OR академия OR женская', es: '"Real Madrid" Castilla OR cantera OR femenino', en: '"Real Madrid" Castilla OR academy OR women' },
  basket:   { ru: '"Реал Мадрид" баскетбол', es: '"Real Madrid" baloncesto', en: '"Real Madrid" basketball' },
};

const LOCALES = {
  ru: { google: 'hl=ru&gl=RU&ceid=RU:ru', bing: 'ru-RU' },
  es: { google: 'hl=es&gl=ES&ceid=ES:es', bing: 'es-ES' },
  en: { google: 'hl=en-GB&gl=GB&ceid=GB:en', bing: 'en-GB' },
};


// ---------- РАЗБОР RSS ----------
function decode(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] !== '#') return named[e.toLowerCase()] ?? m;
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n <= 0x10ffff ? String.fromCodePoint(n) : m;
    })
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'));
  return m ? decode(m[1]) : '';
}

function parseRss(xml) {
  const items = [];
  for (const block of xml.split(/<item[\s>]/i).slice(1, 81)) {
    let title = tag(block, 'title');
    let link = tag(block, 'link');
    const source = tag(block, 'source') || tag(block, 'News:Source');
    // Google дописывает название издания в конец заголовка — убираем
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    // Bing прячет настоящий адрес внутри параметра url
    if (link.includes('bing.com/news/apiclick')) {
      try { link = new URL(link).searchParams.get('url') || link; } catch {}
    }
    const time = Date.parse(tag(block, 'pubDate')) || 0;
    let image = tag(block, 'News:Image').replace(/^http:/, 'https:');
    if (image.includes('bing.com/th')) image += '&w=640&h=360&c=14';
    // Краткое описание от издания (у Google вместо него только ссылки)
    const text = link.includes('news.google.com') ? '' : tag(block, 'description').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (title && /^https?:\/\//.test(link)) items.push({ title, link, source, time, image: image.startsWith('https://') ? image : '', text });
  }
  return items;
}

async function fetchFeed(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; MadridNewsBot/1.0)' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const items = parseRss(await res.text());
  if (!items.length) throw new Error('пустая лента');
  return items;
}

// Сначала Bing Новости (там есть картинки и описания), если мало — добавляем Google
async function getNews(cat, lang) {
  const q = CATEGORIES[cat][lang];
  const loc = LOCALES[lang];
  const sources = [
    'https://www.bing.com/news/search?format=rss&setlang=' + loc.bing + '&mkt=' + loc.bing + '&q=' + encodeURIComponent(q),
    'https://news.google.com/rss/search?q=' + encodeURIComponent(q + ' when:30d') + '&' + loc.google,
  ];
  const seen = new Set();
  const all = [];
  for (const url of sources) {
    if (all.length >= 10) break;
    try {
      for (const n of await fetchFeed(url)) {
        const k = n.title.toLowerCase();
        if (!seen.has(k)) { seen.add(k); all.push(n); }
      }
    } catch (e) {
      console.log('Источник не ответил:', cat, lang, e.message);
    }
  }
  return all.length ? all.sort((a, b) => b.time - a.time).slice(0, 48) : null;
}

// Видео с официального YouTube-канала клуба
async function getVideos() {
  const get = async (url) => {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Cookie: 'SOCS=CAI' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.text();
  };
  const page = await get('https://www.youtube.com/@realmadrid');
  const id = page.match(/feeds\/videos\.xml\?channel_id=(UC[\w-]{22})/)?.[1];
  if (!id) throw new Error('канал не найден');
  const xml = await get('https://www.youtube.com/feeds/videos.xml?channel_id=' + id);
  return xml.split('<entry>').slice(1).map((b) => ({
    id: tag(b, 'yt:videoId'),
    title: tag(b, 'title'),
    time: Date.parse(tag(b, 'published')) || 0,
    short: b.includes('/shorts/'),
  })).filter((v) => /^[\w-]{11}$/.test(v.id)).sort((a, b) => b.short - a.short || b.time - a.time);
}

mkdirSync('site/data', { recursive: true });
copyFileSync('index.html', 'site/index.html');
let ok = 0;
for (const lang of Object.keys(LOCALES)) {
  for (const cat of Object.keys(CATEGORIES)) {
    const items = await getNews(cat, lang);
    if (items) ok++;
    writeFileSync('site/data/' + lang + '-' + cat + '.json', JSON.stringify(items || []));
  }
}
let videos = [];
try { videos = await getVideos(); } catch (e) { console.log('Видео не получены:', e.message); }
writeFileSync('site/data/video.json', JSON.stringify(videos));
console.log('Видео:', videos.length);
console.log('Обновлено разделов:', ok);
// Если не ответило почти всё, не заменяем сайт пустым
if (ok < 17) process.exit(1);
