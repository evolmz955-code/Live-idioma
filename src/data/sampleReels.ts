import type { ReelSample, SavedTranscript } from '../types/translator';

export const SAMPLE_REELS: ReelSample[] = [
  {
    id: 'reel-tokyo',
    platform: 'Instagram',
    creatorHandle: '@tokyo.nightbites',
    title: 'غذای خیابانی شبانه در شینجوکو',
    spokenLanguage: 'ژاپنی',
    imageUrl: '/src/assets/images/reel_tokyo_street_1796189671821.jpg',
    accentLabel: 'Reels · 00:18',
    segments: [
      {
        id: 'tk-1',
        timestamp: '00:00',
        spanish: 'Buenas noches, acabamos de llegar a este pequeño puesto de yakitori en Tokio.',
        persian: 'شب بخیر، همین الان به این غرفه کوچک یاکیتوری در توکیو رسیدیم.',
      },
      {
        id: 'tk-2',
        timestamp: '00:04',
        spanish: 'El chef asa las brochetas sobre carbón blanco para darles un sabor ahumado.',
        persian: 'آشپز سیخ‌ها را روی زغال سفید کباب می‌کند تا طعم دودی بگیرند.',
      },
      {
        id: 'tk-3',
        timestamp: '00:09',
        spanish: 'Esta salsa dulce de soja tiene más de treinta años de tradición familiar.',
        persian: 'این سس سویای شیرین بیش از سی سال قدمت و دستور خانوادگی دارد.',
      },
      {
        id: 'tk-4',
        timestamp: '00:14',
        spanish: 'Si visitas Shinjuku de noche, no puedes perderte esta esquina.',
        persian: 'اگر شب به شینجوکو سر زدید، به هیچ وجه این نبش خیابان را از دست ندهید.',
      },
    ],
  },
  {
    id: 'reel-podcast',
    platform: 'YouTube',
    creatorHandle: '@studio.mindset',
    title: 'چطور عادت‌های روزانه تمرکز را می‌سازند',
    spokenLanguage: 'انگلیسی',
    imageUrl: '/src/assets/images/reel_podcast_studio_1796189672713.jpg',
    accentLabel: 'Shorts · 00:20',
    segments: [
      {
        id: 'pc-1',
        timestamp: '00:00',
        spanish: 'La mayoría de las personas sobreestima lo que puede hacer en un día.',
        persian: 'بیشتر افراد توانایی خود در یک روز را بیش از حد تخمین می‌زنند.',
      },
      {
        id: 'pc-2',
        timestamp: '00:05',
        spanish: 'Pero subestima el impacto de practicar quince minutos cada mañana.',
        persian: 'اما اثر تمرین ۱۵ دقیقه‌ای در هر صبح را دست‌کم می‌گیرند.',
      },
      {
        id: 'pc-3',
        timestamp: '00:10',
        spanish: 'Cuando aprendes un idioma escuchando videos reales, tu oído se adapta rápido.',
        persian: 'وقتی زبانی را با شنیدن ویدیوهای واقعی یاد می‌گیرید، گوش شما سریع عادت می‌کند.',
      },
      {
        id: 'pc-4',
        timestamp: '00:15',
        spanish: 'Guarda las frases que te gustan y repítelas en voz alta hoy mismo.',
        persian: 'جملات مورد علاقه‌تان را ذخیره کنید و همین امروز با صدای بلند تکرارشان کنید.',
      },
    ],
  },
  {
    id: 'reel-paris',
    platform: 'Instagram',
    creatorHandle: '@bonjour.matin',
    title: 'صبحانه و گپ‌وگفت در کافه‌های پاریس',
    spokenLanguage: 'فرانسوی',
    imageUrl: '/src/assets/images/reel_paris_cafe_1796189672791.jpg',
    accentLabel: 'Reels · 00:16',
    segments: [
      {
        id: 'pr-1',
        timestamp: '00:00',
        spanish: 'Buenos días desde el barrio de Le Marais, justo cuando sale el sol.',
        persian: 'صبح بخیر از محله لو ماره، درست در لحظه طلوع آفتاب.',
      },
      {
        id: 'pr-2',
        timestamp: '00:04',
        spanish: 'Aquí la gente pide un espresso corto y un croissant recién horneado.',
        persian: 'اینجا مردم یک اسپرسو کوتاه و یک کروسان تازه پخته‌شده سفارش می‌دهند.',
      },
      {
        id: 'pr-3',
        timestamp: '00:08',
        spanish: 'Lo mejor de sentarse en la terraza es observar la vida de la ciudad.',
        persian: 'بهترین بخش نشستن در تراس کافه، تماشای جریان زندگی در شهر است.',
      },
      {
        id: 'pr-4',
        timestamp: '00:12',
        spanish: '¿Cuál es tu rutina favorita para empezar la mañana con calma?',
        persian: 'روتین محبوب شما برای شروع آرام صبح چیست؟',
      },
    ],
  },
];

export const INITIAL_SAVED_ARCHIVE: SavedTranscript[] = [
  {
    id: 'seed-1',
    title: 'نکات طلایی تمرکز و یادگیری زبان',
    sourceApp: 'YouTube',
    detectedLanguage: 'انگلیسی',
    createdAt: '2026-12-01T14:20:00.000Z',
    segments: [
      {
        id: 'seed-1-a',
        timestamp: '00:00',
        spanish: 'Cuando escuchas un idioma todos los días, tu cerebro crea conexiones nuevas.',
        persian: 'وقتی هر روز به یک زبان گوش می‌دهید، مغز شما مسیرهای عصبی جدید می‌سازد.',
      },
      {
        id: 'seed-1-b',
        timestamp: '00:06',
        spanish: 'Repite cada frase en voz alta para entrenar la pronunciación.',
        persian: 'هر جمله را با صدای بلند تکرار کنید تا تلفظ شما تقویت شود.',
      },
    ],
  },
  {
    id: 'seed-2',
    title: 'سفارش قهوه و معرفی کافه در پاریس',
    sourceApp: 'Instagram',
    detectedLanguage: 'فرانسوی',
    createdAt: '2026-12-01T11:05:00.000Z',
    segments: [
      {
        id: 'seed-2-a',
        timestamp: '00:00',
        spanish: 'Quisiera un café doble y un croissant caliente, por favor.',
        persian: 'لطفاً یک قهوه دوبل و یک کروسان گرم می‌خواهم.',
      },
    ],
  },
  {
    id: 'seed-3',
    title: 'گفتگوی آشپز توکیویی درباره سس سنتی',
    sourceApp: 'Instagram',
    detectedLanguage: 'ژاپنی',
    createdAt: '2026-11-30T19:45:00.000Z',
    segments: [
      {
        id: 'seed-3-a',
        timestamp: '00:00',
        spanish: 'El secreto está en cocinar a fuego lento sobre carbón natural.',
        persian: 'راز کار در پخت آرام روی زغال طبیعی است.',
      },
    ],
  },
];
