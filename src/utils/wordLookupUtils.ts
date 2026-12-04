export interface TextToken {
  text: string;
  isWord: boolean;
  cleanWord: string;
}

export interface WordMeaningResult {
  word: string;
  partOfSpeech: string;
  meaningPersian: string;
  spanishEquivalent?: string;
  contextNote: string;
  source?: 'ai' | 'offline';
}

const TOKEN_SPLIT_REGEX = /([\p{L}\p{N}\p{M}]+(?:['’\-\u200C][\p{L}\p{N}\p{M}]+)*)/gu;
const WORD_CHECK_REGEX = /^[\p{L}\p{N}\p{M}]+(?:['’\-\u200C][\p{L}\p{N}\p{M}]+)*$/u;

export function tokenizeClickableText(text: string): TextToken[] {
  if (!text) return [];
  const parts = text.split(TOKEN_SPLIT_REGEX);
  const tokens: TextToken[] = [];

  for (const part of parts) {
    if (!part) continue;
    if (WORD_CHECK_REGEX.test(part)) {
      tokens.push({
        text: part,
        isWord: true,
        cleanWord: part.trim(),
      });
    } else {
      tokens.push({
        text: part,
        isWord: false,
        cleanWord: '',
      });
    }
  }

  return tokens;
}

export function buildWordLookupCacheKey(word: string, isSpanish: boolean, contextSentence: string): string {
  const normalizedWord = word.trim().toLowerCase();
  const normalizedSentence = contextSentence.trim().slice(0, 120).toLowerCase();
  return `${isSpanish ? 'es' : 'fa'}::${normalizedWord}::${normalizedSentence}`;
}

const OFFLINE_WORD_GLOSSARY: Record<string, Omit<WordMeaningResult, 'word' | 'source'>> = {
  buenas: {
    partOfSpeech: 'صفت / اصطلاح سلام',
    meaningPersian: 'خوب، خوش (در ترکیب‌هایی مثل «Buenas tardes» یعنی «عصر بخیر»)',
    spanishEquivalent: 'buenas',
    contextNote: 'در اسپانیایی برای سلام و احوال‌پرسی مودبانه استفاده می‌شود.',
  },
  tardes: {
    partOfSpeech: 'اسم جمع مؤنث',
    meaningPersian: 'عصر، بعدازظهر',
    spanishEquivalent: 'tardes',
    contextNote: 'همراه با buenas عبارت «عصر بخیر» را می‌سازد.',
  },
  me: {
    partOfSpeech: 'ضمیر مفعولی',
    meaningPersian: 'به من / برای من',
    spanishEquivalent: 'me',
    contextNote: 'قبل از فعل می‌آید تا دریافت‌کننده کار را نشان دهد.',
  },
  pones: {
    partOfSpeech: 'فعل (دوم شخص مفرد از poner)',
    meaningPersian: 'می‌گذاری، می‌آوری، سرو می‌کنی',
    spanishEquivalent: 'poner',
    contextNote: 'در کافه و رستوران معنای محاوره‌ای «سفارش آوردن/ریختن» دارد.',
  },
  un: {
    partOfSpeech: 'حرف تعریف نکره مذکر',
    meaningPersian: 'یک',
    spanishEquivalent: 'un',
    contextNote: 'پیش از اسم مفرد مذکر به کار می‌رود.',
  },
  café: {
    partOfSpeech: 'اسم مذکر',
    meaningPersian: 'قهوه',
    spanishEquivalent: 'café',
    contextNote: 'در ترکیب «café con leche» به معنی قهوه با شیر است.',
  },
  cafe: {
    partOfSpeech: 'اسم مذکر',
    meaningPersian: 'قهوه',
    spanishEquivalent: 'café',
    contextNote: 'شکل استاندارد نوشتاری دارای آکسان روی é است.',
  },
  con: {
    partOfSpeech: 'حرف اضافه',
    meaningPersian: 'با، همراه با',
    spanishEquivalent: 'con',
    contextNote: 'برای بیان همراهی یا ترکیب دو چیز به کار می‌رود.',
  },
  leche: {
    partOfSpeech: 'اسم مؤنث',
    meaningPersian: 'شیر',
    spanishEquivalent: 'leche',
    contextNote: 'نوشیدنی؛ در «café con leche» همراه قهوه می‌آید.',
  },
  por: {
    partOfSpeech: 'حرف اضافه',
    meaningPersian: 'برای، به خاطر',
    spanishEquivalent: 'por',
    contextNote: 'در عبارت «por favor» به معنی «لطفاً» به کار می‌رود.',
  },
  favor: {
    partOfSpeech: 'اسم مذکر',
    meaningPersian: 'لطف، محبت',
    spanishEquivalent: 'favor',
    contextNote: 'در ترکیب «por favor» معادل «لطفاً» است.',
  },
  viajar: {
    partOfSpeech: 'فعل (مصدر)',
    meaningPersian: 'سفر کردن',
    spanishEquivalent: 'viajar',
    contextNote: 'شکل مصدر فعل است و بسته به فاعل صرف می‌شود.',
  },
  subtítulos: {
    partOfSpeech: 'اسم جمع مذکر',
    meaningPersian: 'زیرنویس‌ها',
    spanishEquivalent: 'subtítulos',
    contextNote: 'مفرد آن «subtítulo» به معنای زیرنویس است.',
  },
  en: {
    partOfSpeech: 'حرف اضافه',
    meaningPersian: 'در، به صورتِ',
    spanishEquivalent: 'en',
    contextNote: 'در عبارت «en vivo» به معنی «به صورت زنده» است.',
  },
  vivo: {
    partOfSpeech: 'صفت / اسم',
    meaningPersian: 'زنده، همزمان',
    spanishEquivalent: 'vivo',
    contextNote: 'در عبارت «en vivo» یعنی پخش زنده یا آنی.',
  },
  te: {
    partOfSpeech: 'ضمیر مفعولی (دوم شخص)',
    meaningPersian: 'به تو، به شما',
    spanishEquivalent: 'te',
    contextNote: 'مخاطب فعل را مشخص می‌کند.',
  },
  ayuda: {
    partOfSpeech: 'فعل / اسم',
    meaningPersian: 'کمک می‌کند / کمک',
    spanishEquivalent: 'ayuda',
    contextNote: 'سوم شخص مفرد فعل «ayudar» به معنی کمک کردن.',
  },
  a: {
    partOfSpeech: 'حرف اضافه',
    meaningPersian: 'به، برای',
    spanishEquivalent: 'a',
    contextNote: 'پس از فعل‌هایی مثل ayudar پیش از مصدر فعل دوم می‌آید.',
  },
  aprender: {
    partOfSpeech: 'فعل (مصدر)',
    meaningPersian: 'یاد گرفتن، آموختن',
    spanishEquivalent: 'aprender',
    contextNote: 'مصدر پرکاربرد برای یادگیری زبان یا مهارت.',
  },
  idiomas: {
    partOfSpeech: 'اسم جمع مذکر',
    meaningPersian: 'زبان‌ها',
    spanishEquivalent: 'idiomas',
    contextNote: 'نکته گرامری: با وجود پایان -a، واژه «el idioma» مذکر است.',
  },
  más: {
    partOfSpeech: 'قید',
    meaningPersian: 'بیشتر، -تر',
    spanishEquivalent: 'más',
    contextNote: 'برای ساخت صفت تفضیلی مثل «más rápido» (سریع‌تر) می‌آید.',
  },
  rápido: {
    partOfSpeech: 'صفت / قید',
    meaningPersian: 'سریع، تند',
    spanishEquivalent: 'rápido',
    contextNote: 'به همراه «más» به معنی «سریع‌تر» است.',
  },
  hola: {
    partOfSpeech: 'حرف ندا',
    meaningPersian: 'سلام',
    spanishEquivalent: 'hola',
    contextNote: 'رایج‌ترین سلام دوستانه در زبان اسپانیایی.',
  },
  gracias: {
    partOfSpeech: 'اسم / عبارت تشکر',
    meaningPersian: 'ممنون، متشکرم',
    spanishEquivalent: 'gracias',
    contextNote: 'برای تشکر روزمره و رسمی به کار می‌رود.',
  },
  قهوه: {
    partOfSpeech: 'اسم',
    meaningPersian: 'نوشیدنی قهوه — معادل اسپانیایی: café',
    spanishEquivalent: 'café',
    contextNote: 'در سفارش کافه: «un café con leche» (یک قهوه با شیر).',
  },
  شیر: {
    partOfSpeech: 'اسم',
    meaningPersian: 'شیر خوراکی — معادل اسپانیایی: leche',
    spanishEquivalent: 'leche',
    contextNote: 'در اسپانیایی به صورت مؤنث (la leche) استفاده می‌شود.',
  },
  سفر: {
    partOfSpeech: 'اسم / مصدر',
    meaningPersian: 'مسافرت، سفر کردن — معادل اسپانیایی: viaje / viajar',
    spanishEquivalent: 'viajar',
    contextNote: '«viajar» به معنی سفر کردن و «el viaje» به معنی سفر است.',
  },
  زیرنویس: {
    partOfSpeech: 'اسم',
    meaningPersian: 'متن زیر تصویر ویدیو — معادل اسپانیایی: subtítulo',
    spanishEquivalent: 'subtítulos',
    contextNote: 'حالت جمع پرکاربرد آن «subtítulos» است.',
  },
  زنده: {
    partOfSpeech: 'صفت / قید',
    meaningPersian: 'پخش یا اجرای آنی — معادل اسپانیایی: en vivo',
    spanishEquivalent: 'en vivo',
    contextNote: 'برای ترجمه و پخش همزمان استفاده می‌شود.',
  },
  زبان‌ها: {
    partOfSpeech: 'اسم جمع',
    meaningPersian: 'گویش‌ها و زبان‌ها — معادل اسپانیایی: idiomas',
    spanishEquivalent: 'idiomas',
    contextNote: 'مفرد آن «idioma» (مذکر) است.',
  },
};

export function lookupOfflineWordMeaning(word: string): WordMeaningResult | null {
  const clean = word.trim();
  if (!clean) return null;
  const entry = OFFLINE_WORD_GLOSSARY[clean.toLowerCase()];
  if (!entry) return null;
  return {
    word: clean,
    ...entry,
    source: 'offline',
  };
}
