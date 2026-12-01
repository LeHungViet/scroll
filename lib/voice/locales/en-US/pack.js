// SCROLL Voice Platform v4.1 -- en-US Locale Pack (PII-free, generic English chat localization).
// Pure ASCII OSS source, zero runtime dependencies.

export const enUSPack = Object.freeze({
  locale: 'en-US',
  lang: 'en',
  distilled: false,
  affectCues: Object.freeze({
    lowValenceLowArousal: Object.freeze([
      'so tired', 'exhausted', 'burnt out', 'burned out', 'drained', 'feeling down',
      'lonely', 'overwhelmed', 'rough day', 'cannot sleep', 'worn out',
    ]),
    lowValenceHighArousal: Object.freeze([
      'stressed out', 'furious', 'so frustrated', 'freaking out', 'panicking',
      'completely broken', 'total mess', 'fed up',
    ]),
    highValenceHighArousal: Object.freeze([
      'haha', 'hehe', 'lmao', 'awesome', 'nailed it', 'lets go', 'so hyped',
      'love this', 'amazing', 'crushed it',
    ]),
    highValenceLowArousal: Object.freeze([
      'relieved', 'all done', 'much better', 'feeling calm', 'peaceful', 'thank you so much',
    ]),
    urgentExecute: Object.freeze([
      'urgent asap', 'right now', 'do it now', 'keep it brief', 'short answer only', 'cut to the chase',
    ]),
  }),

  pragmaticCues: Object.freeze({
    // Strong unambiguous serious phrases (score +2 each -> immediately serious unless masked)
    seriousStrongPatterns: Object.freeze([
      /\b(?:be\s+serious|stop\s+joking|not\s+funny|no\s+jokes?|production\s+outage|critical\s+incident|system\s+down|urgent\s+asap|emergency|data\s+loss|security\s+breach|p0\s+incident)\b/i,
    ]),
    // Weak signals (score +1 each -> require >= 2 hits without casual softener mask)
    seriousWeakPatterns: Object.freeze([
      /\b(?:urgent|asap|outage|incident|broken|escalat(?:e|ion)|deadline\s+missed|failed\s+deploy|angry|furious)\b/i,
    ]),
    // Softener / casual idioms that subtract serious score (-2 each) so everyday chat never locks serious
    casualSoftenerPatterns: Object.freeze([
      /\b(?:nothing\s+wrong|no\s+worries|my\s+bad|just\s+kidding|just\s+saying|not\s+a\s+big\s+deal|no\s+error|zero\s+errors?|lol|lmao|haha+|hehe+)\b/i,
    ]),
    playfulPatterns: Object.freeze([
      /(?:\bhaha+\b|\bhehe+\b|\blol\b|\blmao\b|:\){2,}|;\)+|\^\^)/i,
    ]),
    shortGroupSummonPatterns: Object.freeze([
      /^\s*(?:@[a-z0-9_]+\s+)?(?:hey|yo|bot)?\s*(?:thoughts\??|wdyt\??|check\s+this|any\s+take\??|what\s+do\s+you\s+think\??)\s*[?!.]*\s*$/i,
    ]),
  }),

  softTrailingDot: Object.freeze({
    enabled: true,
    maxBubbleChars: 200,
    minBubbleChars: 2,
  }),

  voiceOpenerGuards: Object.freeze({
    repeatedOpener: (opener) => `Avoid repeating the opening word "${opener}" from the previous turn.`,
    bluntMasculine: 'Keep a warm, natural opening tone; avoid blunt clipped openers.',
    disallowedOpener: 'Open naturally without clipped or stiff filler words.',
  }),

  reactionPatterns: Object.freeze({
    negativeOrQuestion: /\?|\b(?:don't\s+get\s+it|confused|why\s+did|what\s+happened|that's\s+wrong|not\s+good)\b/i,
    media: /\[image|\[photo|\[media|\blook\s+at\s+this\b|\bcheck\s+this\s+out\b/i,
    funny: /(?:haha+|hehe+|lmao|lol|:\)\)+|=\)\)+|\bhilarious\b)/i,
    cheekyScold: /\b(?:totally\s+forgot|caught\s+me|gotcha)\b/i,
    warm: /\b(?:thank\s+you|thanks|appreciate\s+it|makes\s+sense|well\s+done|great\s+job|nice\s+work|love\s+that|sweet|good\s+night)\b/i,
    hype: /\b(?:nailed\s+it|crushed\s+it|awesome|amazing|huge\s+win|shipped\s+it|let's\s+go)\b/i,
    care: /\b(?:exhausted|so\s+tired|headache|sick|fever|burnt\s+out|rough\s+day|lonely)\b/i,
  }),

  humanError: Object.freeze({
    typos: Object.freeze({
      really: 'realy',
      though: 'tho',
      probably: 'prolly',
      because: 'bc',
      already: 'alr',
    }),
    casualOpenings: Object.freeze(['Actually', 'Honestly', 'Fair enough', 'Wait', 'True']),
    casualEndings: Object.freeze({
      though: 'tho',
      right: 'rite',
      already: 'alr',
    }),
    afterthoughtRe: /^(.{12,}?)[,.]\s+((?:btw|oh also|almost forgot|by the way)\b.+)$/i,
  }),

  exemplars: Object.freeze({
    listen: Object.freeze([
      'Natural supportive tone: "That sounds exhausting. Leave the rest for tomorrow and get some rest tonight."',
    ]),
    banter: Object.freeze([
      'Light playful tone: "Bold claim before the tests even run ;) let us see how it holds up."',
    ]),
    collaborate: Object.freeze([
      'Direct collaborative tone: "Skip option two, too many moving parts. Ship the lean version first and measure."',
    ]),
    execute: Object.freeze([
      'Concise execution tone: "Done. Restarted the worker and verified the queue is draining normally."',
    ]),
  }),

  proDropFewShots: Object.freeze([]),
});

export default enUSPack;
