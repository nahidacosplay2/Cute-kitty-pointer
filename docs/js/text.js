// Все слова, фразочки и форматирование — в одном месте.

/** Русское склонение: plural(3, 'очко', 'очка', 'очков') → 'очка' */
export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

export const pointsWord = (n) => plural(n, 'очко', 'очка', 'очков');

/** 1 754 000 мс → «29:14» */
export function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** «минуту», «5 минут», «полчаса» — сколько ещё ждать, словами. */
export function formatWait(ms) {
  const min = Math.ceil(ms / 60_000);
  if (min <= 1) return 'меньше минуты';
  return `${min} ${plural(min, 'минуту', 'минуты', 'минут')}`;
}

const MONTHS = ['янв.', 'февр.', 'марта', 'апр.', 'мая', 'июня', 'июля', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
const two = (n) => String(n).padStart(2, '0');

/** «только что», «5 минут назад», «вчера в 14:05», «3 нояб. в 09:30» */
export function formatAgo(t, now) {
  const diff = Math.max(0, now - t);
  const sec = Math.floor(diff / 1000);
  if (sec < 50) return 'только что';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} ${plural(min, 'минуту', 'минуты', 'минут')} назад`;
  const hours = Math.round(min / 60);
  if (hours < 6) return `${hours} ${plural(hours, 'час', 'часа', 'часов')} назад`;

  const d = new Date(t);
  const today = new Date(now);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((dayStart(today) - dayStart(d)) / 86_400_000);
  if (days === 0) return `сегодня в ${clock}`;
  if (days === 1) return `вчера в ${clock}`;
  const year = d.getFullYear() === today.getFullYear() ? '' : ` ${d.getFullYear()}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${year} в ${clock}`;
}

/** Число с «настоящим» минусом: 3 → «3», −2 → «−2». Знак можно заменить, если в шрифте его нет. */
export const formatScore = (n, minus = '−') => (n < 0 ? `${minus}${Math.abs(n)}` : String(n));

// ---------- звания ----------

export const RANKS = [
  { min: -Infinity, title: 'Вредный котик', emoji: '😼' },
  { min: 0, title: 'Котёнок', emoji: '🐱' },
  { min: 5, title: 'Хороший котик', emoji: '😺' },
  { min: 15, title: 'Очень хороший котик', emoji: '😸' },
  { min: 30, title: 'Замечательный котик', emoji: '😻' },
  { min: 60, title: 'Лучший котик на свете', emoji: '👑' },
  { min: 100, title: 'Легендарный котик', emoji: '🌟' },
];

/** → { level, title, emoji, next: { title, min } | null, toNext, progress: 0..1 } */
export function rankOf(points) {
  let level = 0;
  for (let i = 0; i < RANKS.length; i++) if (points >= RANKS[i].min) level = i;
  const cur = RANKS[level];
  const next = RANKS[level + 1] ?? null;
  let progress = 1;
  let toNext = 0;
  if (next) {
    toNext = next.min - points;
    const from = Number.isFinite(cur.min) ? cur.min : Math.min(points, next.min - 5);
    progress = Math.min(1, Math.max(0, (points - from) / (next.min - from)));
  }
  return { level, title: cur.title, emoji: cur.emoji, next, toNext, progress };
}

// ---------- фразочки ----------

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');
export const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** Характер каждой странички: кто «говорит» и какими словами. */
const VOICES = {
  // Арис: всё на свете — это RPG
  murk: {
    speaker: 'Арис',
    idle: [
      'Новый квест: похвалить {partner}!',
      'Пан-пака-пан! Кто сегодня хороший котик?',
      '{me} снова в игре. Мяу!',
      'Звёздочка — это как очки опыта, только милее.',
      'Арис верит: {partner} — очень хороший котик.',
      'Сохранение загружено. Продолжаем любить {partner}!',
    ],
    gavePlus: ['Пан-пака-пан! {partner} получает +1!', 'Квест выполнен: {partner} +1 к хорошести!'],
    gaveMinus: ['Критический удар… у {partner} −1.', 'Ой. {partner} теряет одно очко.'],
    gotPlus: ['Пан-пака-пан! {partner} дарит тебе +1!', 'Получен предмет: звёздочка от {partner}!'],
    gotMinus: ['Ловушка! {partner} забирает у тебя очко.', '−1 от {partner}… Арис в тебя верит!'],
    ready: ['Навык перезарядился: звёздочки готовы!'],
    welcome: 'Добро пожаловать в игру, {me}!',
  },
  // Ибуки: радость, солнышко и «ура!»
  rere: {
    speaker: 'Ибуки',
    idle: [
      'Ура, {me} тут! Ибуки рада!',
      'Кто сегодня хороший котик? Наверное, {partner}!',
      'Ибуки думает, {partner} заслуживает звёздочку!',
      'Хорошим котикам — звёздочки. Вот так!',
      'Мяу! Не забудь похвалить {partner}.',
      'Солнышко светит, звёздочки ждут!',
    ],
    gavePlus: ['Ура-а! {partner} получает звёздочку!', 'Ибуки хлопает: +1 для {partner}!'],
    gaveMinus: ['Ой-ой… у {partner} минус звёздочка.', 'Эх, {partner}… −1.'],
    gotPlus: ['Ура! {partner} дарит тебе звёздочку!', 'Смотри-смотри, +1 от {partner}!'],
    gotMinus: ['Ой… {partner} забирает у тебя очко.', '−1 от {partner}. Ибуки тебя обнимает!'],
    ready: ['Звёздочки проснулись! Можно дарить!'],
    welcome: 'Ура, {me} в гостях у Ибуки!',
  },
};

export function voice(user, names) {
  const v = VOICES[user];
  return {
    speaker: v.speaker,
    say: (kind) => fill(Array.isArray(v[kind]) ? pick(v[kind]) : v[kind], names),
    all: (kind) => v[kind].map((s) => fill(s, names)),
  };
}

export const NOTE_CHIPS = {
  plus: ['за обнимашки', 'за вкусняшку', 'за заботу', 'за мурчание', 'просто так 💖'],
  minus: ['за вредность', 'за царапки', 'не слушается', 'шалит'],
};

/** Общие тексты интерфейса. */
export const T = {
  brand: 'Good Kitty Points',
  loginLead: 'Это твоя страничка. Скажи секретное слово — и заходи, котик.',
  loginPlaceholder: 'секретное слово',
  loginRemember: 'Запомнить меня здесь',
  loginButton: 'Войти',
  loginWrong: ['Не то слово… попробуй ещё разок', 'Мяу? Это не оно', 'Котик не узнаёт пароль', 'Почти! Но нет'],
  loginEmpty: 'Сначала напиши секретное слово',
  loginLocked: (sec) => `Слишком много попыток. Котик отдыхает ${sec} с…`,
  loginChecking: 'Проверяю…',
  noCrypto: 'Эту страничку нужно открыть по защищённой ссылке (https) в современном браузере.',

  partnerPoints: 'Очки котика',
  myPoints: 'Мои очки',
  pointsLabel: 'good kitty points',
  give: 'подарить',
  take: 'забрать',

  readyTitle: 'Звёздочки готовы!',
  readyText: 'Подари +1 или забери −1. Выбирай с умом — это раз в 30 минут.',
  coolingTitle: 'Звёздочки заряжаются',
  coolingText: 'Одно действие раз в 30 минут. А пока можно обнять котика.',
  nope: (wait) => `Звёздочки ещё заряжаются: ${wait}`,
  otherDevice: (wait) => `Звёздочка уже потрачена с другого устройства. Осталось ${wait}.`,

  confirmPlus: (partner) => ['Подарить ', partner, ' +1?'],
  confirmMinus: (partner) => ['Забрать у ', partner, ' очко?'],
  confirmText: 'Следующая звёздочка будет через 30 минут.',
  notePlaceholder: 'за что? (можно не писать)',
  cancel: 'Передумать',
  okPlus: 'Подарить +1',
  okMinus: 'Забрать −1',

  mineHint: (partner) => `Их дарит ${partner}. Себе начислить нельзя — совсем никак :3`,
  toNext: (n, title) => `до «${title}» ещё ${n}`,
  maxRank: 'выше только звёзды!',

  history: 'История',
  historyEmpty: 'Пока тут пусто. Самое время подарить первую звёздочку!',
  more: 'Показать ещё',
  less: 'Свернуть',

  away: (plus, minus, partner) => {
    const parts = [];
    if (plus) parts.push(`+${plus}`);
    if (minus) parts.push(`−${minus}`);
    return `Пока тебя не было: ${parts.join(' и ')} от ${partner}`;
  },

  footer: ['сделано с ', ' для murk и rere'],
  switchKitty: 'я другой котик',
  logout: 'Выйти',
  bye: 'До встречи, котик!',
  soundOn: 'Звук включён',
  soundOff: 'Звук выключен',

  demoTitle: 'Демо-режим',
  demoText: 'Очки пока живут только в этом браузере. Чтобы вы оба видели их с любых устройств, хозяину сайта нужно один раз подключить хранилище.',
  demoButton: 'Подключить хранилище',
  offlineTitle: 'Нет связи с хранилищем',
  offlineText: 'Показываю то, что помню. Как только интернет вернётся — всё обновится само.',
  rateTitle: 'GitHub просит передышку',
  rateText: 'Слишком много запросов. Через пару минут всё заработает само.',
  retry: 'Попробовать ещё раз',
  brokenTitle: 'Ключ от хранилища не подходит',
  brokenText: 'Хозяину сайта нужно заново подключить хранилище на странице настройки.',
  brokenButton: 'Открыть настройку',

  errNetwork: 'Нет связи. Проверь интернет и попробуй ещё разок.',
  errRate: 'GitHub просит чуть подождать. Попробуй через минутку.',
  errGeneric: 'Что-то пошло не так. Попробуй ещё раз.',
  syncOk: 'на связи',
  syncDemo: 'демо',
  syncOff: 'нет связи',
};
