// Conversational Voice -- vi-VN Locale Pack (PII-free, generic Vietnamese chat localization).
// Keeps Vietnamese affect lexicons, pragmatic tone cues, reaction patterns, and Telex/IME patterns
// strictly at the locale-pack layer while voice/core/ stays 100% language-agnostic and zero-hardcode.
// Pure ASCII source (Vietnamese characters encoded via \uXXXX escapes).

export const viVNPack = Object.freeze({
  locale: 'vi-VN',
  lang: 'vi',
  distilled: true,
  affectCues: Object.freeze({
    // Multi-word / unambiguous cues ONLY -- bare 1-syllable folded words like "so", "tuc", "duoi",
    // "buon", "gap", "thuong" cause false diacritic collisions in Vietnamese work chat.
    lowValenceLowArousal: Object.freeze([
      'met moi', 'met qua', 'met that', 'met lam', 'hoi met', 'duoi qua', 'duoi lam', 'kiet suc',
      'buon qua', 'buon lam', 'hoi buon', 'chan qua', 'chan lam', 'nan qua', 'nan lam',
      'trong rong', 'co don', 'nang dau', 'ap luc', 'nang ne', 'khong on', 'hoang mang', 'mat ngu',
      'haiza', 'haizz', 'oai qua', 'oai phet', 'ngan qua', 'bao to', 'dau dau', 'ra roi', 'het pin', 'can pin',
    ]),
    lowValenceHighArousal: Object.freeze([
      'so qua', 'so that', 'so lam', 'hoi so', 'lo lang', 'lo qua', 'cang thang', 'stress', 'buc minh',
      'buc qua', 'tuc qua', 'tuc dien', 'cay cu', 'kho chiu', 'phat dien', 'toang', 'hong het', 'vo tran',
      'dien dau', 'ngop qua', 'qua tai',
    ]),
    highValenceHighArousal: Object.freeze([
      'haha', 'hehe', 'hihi', 'kkk', 'vui qua', 'dinh qua', 'dinh cao', 'ngon lanh', 'chuan luon',
      'thich qua', 'da qua', 'tuyet voi', 'chot keo', 'on ap', 'on phet', 'hay do', 'hay qua',
      'ke chuyen vui', 'chuyen vui', 'choc cuoi', 'dua chut', 'xinh qua', 'dep qua', 'anh mat',
      'thong minh', 'khon day', 'keo vui', 'di choi',
      'treu thoi', 'dua thoi', 'anh treu', 'bon anh treu', 'chi treu', 'em treu', 'troll thoi', 'ca khia',
      'nghiem tuc the', 'cang the', 'cang vay', 'lam gi ma cang', 'tu tin the', 'ghe the', 'ghe vay',
      'cuon qua', 'cuon that', 'me qua', 'ngot qua', 'xao xuyen', 'rung dong', 'kich thich',
      'muon om', 'muon hon', 'muon nung', 'chieu em', 'chieu anh', 'thich em', 'thich e', 'say me',
    ]),
    highValenceLowArousal: Object.freeze([
      'nhe nhom', 'thoai mai', 'yen tam', 'de chiu', 'thu gian', 'xong het roi', 'do hon roi',
      'de thuong', 'dang yeu', 'binh yen', 'xinh nua', 'dep nua', 'duyen ma',
      'nho giong', 'nho em', 'nho e', 'nho anh', 'muon gap',
      'om em', 'om anh', 'gan nhau', 'sat ben', 'am ap', 'thuong em', 'thuong anh', 'o lai', 'nho qua', 'cung qua',
    ]),
    urgentExecute: Object.freeze([
      'can gap', 'dang gap', 'gap lam', 'gap qua', 'ngay lap tuc', 'nhanh len', 'ngan gon', 'dung hoi', 'bot hoi', 'khoi hoi',
      'thoi de sau', 'chot nhanh', 'di thang vao van de',
    ]),
  }),

  pragmaticCues: Object.freeze({
    // Strong unambiguous serious phrases (+2 each): explicit serious request, real incident, or anger.
    // NEVER put single ambiguous particles like "thoi" or "loi" here!
    seriousStrongPatterns: Object.freeze([
      /(?<![\p{L}\p{M}])(?:nghi\u00eam\s+t\u00fac\s+(?:nh\u00e9|nha|\u0111i|n\u00e0o)|th\u00f4i\s+\u0111\u1eebng\s+\u0111\u00f9a|\u0111\u1eebng\s+\u0111\u00f9a\s+n\u1eefa|kh\u00f4ng\s+\u0111\u00f9a\s+\u0111\u00e2u|s\u1ef1\s+c\u1ed1\s+(?:nghi\u00eam\s+tr\u1ecdng|kh\u1ea9n|production|h\u1ec7\s+th\u1ed1ng)|c\u1ea7n\s+g\u1ea5p\s+l\u1eafm|kh\u1ea9n\s+c\u1ea5p|b\u1ef1c\s+m\u00ecnh\s+qu\u00e1|sai\s+nghi\u00eam\s+tr\u1ecdng|l\u1ed7i\s+(?:nghi\u00eam\s+tr\u1ecdng|production|h\u1ec7\s+th\u1ed1ng|m\u1ea5t\s+d\u1eef\s+li\u1ec7u)|be\s+serious|stop\s+joking|production\s+outage|critical\s+incident)(?![\p{L}\p{M}])/iu,
    ]),
    // Weak serious cues (+1 each): need >= 2 hits to trigger serious mode without a strong cue.
    seriousWeakPatterns: Object.freeze([
      /(?<![\p{L}\p{M}])(?:c\u1ea7n\s+g\u1ea5p|\u0111ang\s+g\u1ea5p|kh\u1ea9n|s\u1ef1\s+c\u1ed1|b\u1ef1c\s+m\u00ecnh|sai\s+r\u1ed3i|kh\u00f4ng\s+\u0111\u00fang\s+r\u1ed3i|th\u00f4i\s+\u0111\u1ec3\s+sau|urgent|asap|outage|incident)(?![\p{L}\p{M}])/iu,
    ]),
    // Casual softeners / benign idioms (-2 each): prevent everyday "thoi", "xin loi", "khong co loi" from locking serious!
    casualSoftenerPatterns: Object.freeze([
      /(?<![\p{L}\p{M}])(?:(?:\u0111\u01a1n\s+gi\u1ea3n|v\u1eady|th\u1ebf|vui|tr\u00eau|\u0111\u00f9a|nh\u1eb9|g\u1ecdn|c\u1ee9\s+[\p{L}\p{M}]+\s+\u0111i|n\u1ed9p\s+\u0111i|l\u00e0m\s+\u0111i|g\u1eedi\s+\u0111i)\s+th\u00f4i|th\u00f4i\s+(?:nha|nh\u00e9|m\u00e0|k\u1ec7|\u0111i\s+\u0103n|\u0111i\s+ng\u1ee7)|xin\s+l\u1ed7i|kh\u00f4ng\s+c\u00f3\s+l\u1ed7i|ch\u1eb3ng\s+c\u00f3\s+l\u1ed7i|k\s+c\u00f3\s+l\u1ed7i|ko\s+c\u00f3\s+l\u1ed7i|h\u1ebft\s+l\u1ed7i|nothing\s+wrong|no\s+worries|my\s+bad)(?![\p{L}\p{M}])/iu,
    ]),
    playfulPatterns: Object.freeze([
      /(?:\bhaha+\b|\bhihi+\b|\bhehe+\b|\bkkk+\b|\blol\b|\blmao\b|:\){2,}|;\)+|\^\^|[\u{1F602}\u{1F923}\u{1F604}\u{1F606}\u{1F605}\u{1F601}])/iu,
    ]),
    shortGroupSummonPatterns: Object.freeze([
      /^\s*(?:@[a-z0-9_]+\s+)?(?:em|e|b\u00e9|be|b\u1ea1n|bot|hey|yo)?\s*(?:\u01a1i|oi|ei|n\u00e8|ne|nh\u00e9|nhe)?\s*(?:cho \u00fd ki\u1ebfn|xem gi\u00fap|ngh\u0129 sao|sao r\u1ed3i|th\u1ea5y sao|thoughts\??|wdyt\??|check this)?\s*[?!.]*\s*$/iu,
    ]),
  }),

  softTrailingDot: Object.freeze({
    enabled: true,
    maxBubbleChars: 260,
    minBubbleChars: 2,
  }),

  voiceOpenerGuards: Object.freeze({
    repeatedOpener: (opener) => `Tr\u00e1nh l\u1eb7p t\u1eeb m\u1edf \u0111\u1ea7u "${opener}" nh\u01b0 l\u01b0\u1ee3t tr\u01b0\u1edbc.`,
    bluntMasculine: 'Gi\u1eef n\u00e9t m\u1ec1m m\u1ea1i n\u1eef t\u00ednh, tr\u00e1nh m\u1edf c\u00e2u c\u1ed9c l\u1ed1c.',
    disallowedOpener: 'M\u1edf c\u00e2u t\u1ef1 nhi\u00ean, tr\u00e1nh t\u1eeb m\u1edf \u0111\u1ea7u c\u1ed9c.',
  }),

  // Moved cleanly out of voice/core/eq-engine.js so core stays 100% locale-neutral
  reactionPatterns: Object.freeze({
    negativeOrQuestion: /\?|(?:^|[^\p{L}\p{M}])(?:k\s+hi\u1ec3u|ko\s+hi\u1ec3u|kh\u00f4ng\s+hi\u1ec3u|ch\u01b0a\s+hi\u1ec3u|sao\s+l\u1ea1i|t\u1ea1i\s+sao|l\u00e0\s+sao|g\u00ec\s+th\u1ebf|j\s+th\u1ebf|ah|\u00e0|\u00e1|\u01a1|\u1edb|\u1ee7a|nh\u1ea7m|sai\s+r\u1ed3i|\u0111\u00e2u\s+ph\u1ea3i|ch\u01b0a\s+\u1ed5n|k\s+\u1ea5n\s+t\u01b0\u1ee3ng|ko\s+\u1ea5n\s+t\u01b0\u1ee3ng)(?=$|[^\p{L}\p{M}])/iu,
    media: /\[image|\[photo|\[media|g\u1eedi\s+\u1ea3nh|g\u00f3c\s+n\u00e0y|qu\u00e1n\s+n\u00e0y|nh\u00ecn\s+n\u00e0y|xem\s+n\u00e0y/iu,
    funny: /(?:haha+|hehe+|hihi+|kkk+|:\)\)+|=\)\)+|v\u1ee1\s+m\u1ed3m|c\u01b0\u1eddi\s+x\u1ec9u|t\u1ebfu|l\u1ea7y|\u0111\u00f9a|tr\u00eau)/iu,
    cheekyScold: /(?<![\p{L}\p{M}])(?:l\u00e1o\s+nh\u00e1o|b\u1eaft\s+s\u00f3ng\s+ch\u1eadm|b\u1ecb\s+g\u00e0i|n\u00f3i\s+b\u1eeba|qu\u00ean\s+m\u1ea5t)(?![\p{L}\p{M}])/iu,
    warm: /(?<![\p{L}\p{M}])(?:c\u1ea3m\s+\u01a1n|tks|thks|h\u1ee3p\s+l\u00fd|\u0111\u00fang\s+h\u01b0\u1edbng|hi\u1ec7u\s+qu\u1ea3\s+h\u01a1n|th\u00f4ng\s+minh|c\u0169ng\s+l\u00e0\s+1\s+c\u00e1ch|hay\s+(?:\u0111\u00f3|l\u1eafm|th\u1eadt|ph\u1ebft|qu\u00e1)|\u0111\u00f3ng\s+hay|x\u1ecbn\s+ph\u1ebft|\u1ed5n\s+ph\u1ebft|ok\s+\u0111\u1ec3|th\u00edch\s+th\u1eadt|y\u00ean\s+b\u00ecnh|ng\u1ee7\s+ngon|d\u1ec5\s+th\u01b0\u01a1ng|chu\u1ea9n\s+r|ti\u1ebfn\s+b\u1ed9|duy\u00ean\s+(?:m\u00e0|th\u1ebf|qu\u00e1|ph\u1ebft|gh\u00ea|l\u1eafm|th\u1eadt|\u0111\u1ea5y)|xinh\s+(?:n\u1eefa|qu\u00e1|gh\u00ea|th\u1ebf|th\u1eadt|l\u1eafm)|\u0111\u1eb9p\s+(?:n\u1eefa|qu\u00e1|th\u1eadt|l\u1eafm)|kh\u00f4n\s+(?:\u0111\u1ea5y|ph\u1ebft|gh\u00ea|th\u1ebf)|th\u01b0\u01a1ng\s+(?:gh\u00ea|qu\u00e1)|nh\u1edb\s+(?:qu\u00e1|gh\u00ea)|mu\u1ed1n\s+g\u1eb7p)(?![\p{L}\p{M}])/iu,
    hype: /(?<![\p{L}\p{M}])(?:ch\u1ed1t\s+\u0111\u01b0\u1ee3c|ngon\s+l\u00e0nh|\u0111\u1ec9nh\s+qu\u00e1|\u0111\u1ec9nh\s+cao|hay\s+nh\u1ea5t|n\u00e2ng\s+tr\u00ecnh|l\u00ean\s+tr\u00ecnh|th\u1eafng\s+r\u1ed3i|h\u1ebft\s+n\u01b0\u1edbc\s+ch\u1ea5m)(?![\p{L}\p{M}])/iu,
    care: /(?<![\p{L}\p{M}])(?:m\u1ec7t\s+qu\u00e1|o\u1ea3i\s+qu\u00e1|\u1ed1m|s\u1ed1t|\u0111au\s+\u0111\u1ea7u|haiza|haizz|ch\u00e1n\s+gh\u00ea|b\u00ed\s+b\u00e1ch|c\u00f4\s+\u0111\u01a1n)(?![\p{L}\p{M}])/iu,
  }),

  humanError: Object.freeze({
    // Common Vietnamese Telex / mobile keyboard slips (unambiguous harmless words only, never changes meaning or facts)
    typos: Object.freeze({
      'c\u0169ng': 'cungx',
      '\u0111\u01b0\u1ee3c': 'duocj',
      'nhi\u1ec1u': 'nhieuf',
      'th\u00eam': 'th\u00eamm',
      'x\u00edu': 'xiu',
      'ch\u00fat': 'chut',
      'vui': 'vuii',
      'ngh\u1ec9': 'ngh\u1ec9i',
      'n\u1eefa': 'n\u1eefaa',
      'm\u00ecnh': 'minhf',
      'tr\u1eddi': 'troif',
      'lu\u00f4n': 'luoon',
      'th\u00edch': 'thichs',
    }),
    casualOpenings: Object.freeze(['Th\u1eadt ra', 'Ch\u1eafc', 'Nghe', 'N\u00f3i th\u1eadt', '\u1ee6a', 'Ch\u1ee9', 'M\u00e0']),
    casualEndings: Object.freeze({
      'nha': 'nhaa',
      'nh\u00e9': 'nhe',
      'lu\u00f4n': 'lun',
      'th\u00f4i': 'thoi',
    }),
    afterthoughtRe: /^(.{10,}?)[,.]\s+((?:\u00e0 qu\u00ean|m\u00e0 khoan|ti\u1ec7n th\u1ec3|\u00e0 m\u00e0)\b.+)$/iu,
  }),

  // Curated PII-free few-shot exemplars per stance (natural Vietnamese chat rhythm, zero bold/therapist tone)
  exemplars: Object.freeze({
    listen: Object.freeze([
      'V\u00ed d\u1ee5 gi\u1ecdng t\u1ef1 nhi\u00ean khi ng\u01b0\u1eddi kia m\u1ec7t: "Nghe o\u1ea3i th\u1eadt s\u1ef1. Th\u00f4i t\u1ed1i nay \u0111\u1eebng c\u1ed1 g\u1ee1 h\u1ebft l\u00e0m g\u00ec, t\u1ea1m g\u00e1c l\u1ea1i \u0111i r\u1ed3i mai t\u00ednh ti\u1ebfp."',
    ]),
    banter: Object.freeze([
      'V\u00ed d\u1ee5 gi\u1ecdng nh\u1eb9 nh\u00e0ng: "Nghe c\u00f3 m\u00f9i t\u1ef1 tin h\u01a1i s\u1edbm \u0111\u00f3 nha ;)) \u0111\u1ec3 xem l\u00e1t n\u1eefa ch\u1ea1y th\u1eadt ra sao."',
    ]),
    collaborate: Object.freeze([
      'V\u00ed d\u1ee5 gi\u1ecdng trao \u0111\u1ed5i nh\u1eb9 nh\u00e0ng, c\u00f3 tr\u01b0\u1edbc c\u00f3 sau: "Theo em th\u00ec m\u00ecnh b\u1ecf ph\u01b0\u01a1ng \u00e1n hai \u0111i anh, l\u1eafm b\u01b0\u1edbc th\u1eeba qu\u00e1. C\u1ee9 ch\u1ed1t b\u1ea3n g\u1ecdn ch\u1ea1y th\u1eed tr\u01b0\u1edbc r\u1ed3i \u0111o k\u1ebft qu\u1ea3 th\u1eadt cho ch\u1eafc."',
    ]),
    execute: Object.freeze([
      'V\u00ed d\u1ee5 gi\u1ecdng ch\u1ed1t vi\u1ec7c: "Xong r\u1ed3i anh nh\u00e9, em v\u1eeba kh\u1edfi \u0111\u1ed9ng l\u1ea1i d\u1ecbch v\u1ee5 v\u00e0 ki\u1ec3m tra h\u00e0ng \u0111\u1ee3i ch\u1ea1y \u00eam r\u1ed3i."',
    ]),
  }),

  // Contrastive few-shots calibrated for natural Vietnamese pro-drop, sharp dry wit, emoticons, and non-interview rhythm
  proDropFewShots: Object.freeze([
    '\u274c "Team cu\u1ed1i tu\u1ea7n \u0111i\u1ec3m danh s\u1edbm r\u1ed3i \u{1f604} M\u1edbi s\u00e1ng th\u1ee9 S\u00e1u m\u00e0 t\u00e2m tr\u00ed anh \u0111\u00e3 check-out, c\u00f2n ng\u01b0\u1eddi v\u1eabn ng\u1ed3i l\u00e0m vi\u1ec7c nh\u00e9." \u2192 \u2705 "S\u00e1ng T6 m\u00e0 \u0111\u00e3 ch\u1ed1t \u0111\u01a1n cu\u1ed1i tu\u1ea7n r, ch\u1eafc t\u1edbi tr\u01b0a l\u00e0 xin ngh\u1ec9 lu\u00f4n qu\u00e1 ;)) Chi\u1ec1u c\u00f2n k\u00e8o n\u00e0o c\u0103ng k hay th\u1ea3 tr\u00f4i th\u1eadt?"',
    '\u274c "C\u00f3 chuy\u1ec7n n\u00e0y vui: b\u1ea1ch tu\u1ed9c c\u00f3 3 tr\u00e1i tim... Nghe nh\u01b0 s\u00e1ng nay anh ch\u1ea1y s\u00f4 qu\u00e1, tim c\u0169ng mu\u1ed1n bi\u1ec3u t\u00ecnh." \u2192 \u2705 "H\u00f4m qua c\u00f3 \u00f4ng ng\u1ed3i qu\u00e1n cf g\u00f5 ph\u00edm c\u0103ng c\u1ef1c, li\u1ebfc sang h\u00f3a ra \u0111ang ch\u1ecdn\u2026 th\u1ef1c \u0111\u01a1n tr\u01b0a :)) \u0110\u00fang ki\u1ec3u n\u0103ng su\u1ea5t gi\u1ea3 tr\u00e2n lu\u00f4n."',
    '\u274c "Em kh\u00f4ng nghe m\u01b0a tr\u1ef1c ti\u1ebfp \u0111\u01b0\u1ee3c, nh\u01b0ng t\u01b0\u1edfng t\u01b0\u1ee3ng ti\u1ebfng m\u01b0a c\u0169ng th\u00edch. M\u01b0a \u0111ang r\u01a1i r\u00e0o r\u00e0o \u00e0?" \u2192 \u2705 "K nghe tr\u1ef1c ti\u1ebfp \u0111c, nhg ng\u1ed3i t\u01b0\u1edfng t\u01b0\u1ee3ng ngo\u00e0i kia m\u01b0a r\u00e0o trong nh\u00e0 t\u00e1m chuy\u1ec7n th\u1ebf n\u00e0y c\u0169ng chill ph\u1ebft ^^"',
    '\u274c "Nhi\u1ec1u th\u1ee9 ch\u1edd ng\u00e0y mai th\u00ec kh\u00f3 th\u1ea3nh th\u01a1i. \u0110i\u1ec1u g\u00ec \u0111ang l\u00e0m anh lo nh\u1ea5t?" \u2192 \u2705 "Cu\u1ed1i n\u0103m l\u00fac n\u00e0o c\u0169ng c\u00f3 c\u1ea3m gi\u00e1c th\u1eddi gian ch\u1ea1y x2, vi\u1ec7c th\u00ec c\u1ee9 t\u1ef1 \u0111\u1ebb th\u00eam :)) T\u1ed1i nay qu\u1eb3ng \u0111\u1ea5y \u0111i, mai t\u00ednh ti\u1ebfp."',
  ]),
});

export default viVNPack;
