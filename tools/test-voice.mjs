/**
 * 语气与句式自检（开发用）
 * 用法：node tools/test-voice.mjs
 *
 * 这一层的风险不是「写错字」，是「写得看起来像规则其实判不了」：
 * 所以每条断言都要能指出「哪个词、哪一句」，不能只判「有没有问题」。
 */
import { VOICE, BANNED_ALWAYS, voiceOf, checkVoice, voiceBlock } from '../lib/voice.js';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name + (extra ? '  → ' + extra : '')); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

console.log('\n── 七种结论各有各的说法');
{
  const sides = ['build', 'build-trial', 'add', 'hold', 'trim', 'exit', 'wait'];
  for (const side of sides) {
    const v = voiceOf({ stance: { side } });
    check(`${side}：有该说清什么`, typeof v?.frame === 'string' && v.frame.length > 10, v?.frame);
    check(`${side}：有必答项`, Array.isArray(v?.mustSay) && v.mustSay.length > 0, (v?.mustSay ?? []).join(','));
    check(`${side}：有禁语`, Array.isArray(v?.forbid) && v.forbid.length > 0, (v?.forbid ?? []).join('、'));
    check(`${side}：有参考写法`, typeof v?.example === 'string' && v.example.length > 10, '');
  }
  check('结论缺失时不给语气', voiceOf(null) === null && voiceOf({}) === null, '');
  check('未知结论退回「等」那一套（宁可保守）', voiceOf({ stance: { side: 'zzz' } })?.label === '等', voiceOf({ stance: { side: 'zzz' } })?.label);
  // 每套禁语都不一样：如果都一样，那就等于没有按结论换说法
  const forbidSets = sides.map((x) => VOICE[x].forbid.join('|'));
  check('七套禁语各不相同', new Set(forbidSets).size === sides.length, String(new Set(forbidSets).size));
  const frames = sides.map((x) => VOICE[x].frame);
  check('七套句式要求各不相同', new Set(frames).size === sides.length, String(new Set(frames).size));
}

console.log('\n── 禁语要能判出来');
{
  const v = voiceOf({ stance: { side: 'wait' } });
  for (const bad of ['关注为主', '留意机会', '逢低吸纳', '择机', '等待时机', '静待']) {
    const r = checkVoice({ summary: `今天${bad}吧`, why: [], observations: [] }, v);
    check(`「等」这一档抓到「${bad}」`, r.issues.some((x) => x.code === 'banned-word' && x.detail === bad), JSON.stringify(r.issues.map((x) => x.detail)));
  }
  for (const bad of BANNED_ALWAYS) {
    const r = checkVoice({ summary: `K.entry 上方 ${bad}`, why: [], observations: [] }, v);
    check(`通用禁语「${bad}」在任何结论下都抓`, r.issues.some((x) => x.code === 'banned-word'), '');
  }
  // 禁语查的是每一段，不只是 summary
  const r2 = checkVoice({
    summary: '收盘站上 K.entry 再谈买',
    why: ['主要是逢低吸纳的时机问题'],
    observations: [],
  }, v);
  check('禁语出现在 why 里也算（不能只查第一句）', r2.issues.some((x) => x.where === 'why.0'), JSON.stringify(r2.issues));
}

console.log('\n── 必答项：带价的结论要能落到编号上');
{
  const v = voiceOf({ stance: { side: 'build' } });
  const noId = checkVoice({ summary: '可以在合适的位置分批买入，注意分批', why: [], observations: [] }, v);
  check('建仓没写编号 → 判「no-price-id」', noId.issues.some((x) => x.code === 'no-price-id'), JSON.stringify(noId.issues));
  const withId = checkVoice({ summary: '收盘站上 K.entry 就分两批建，跌破 K.stop 作废', why: [], observations: [] }, v);
  check('建仓写了编号 → 通过', withId.ok, JSON.stringify(withId.issues));
  const w = voiceOf({ stance: { side: 'wait' } });
  const waitNoId = checkVoice({ summary: '先不动手，等条件成熟再说', why: [], observations: [] }, w);
  check('「等」没写条件 → 也判 no-price-id', waitNoId.issues.some((x) => x.code === 'no-price-id'), JSON.stringify(waitNoId.issues));
  // 只展示类结论不要求价（trim 有 size/abort，但不要求 price）
  const t = voiceOf({ stance: { side: 'trim' } });
  check('减仓不强制要求价（它要求量与终点）', t.mustSay.includes('size') && t.mustSay.includes('abort'), t.mustSay.join(','));
}

console.log('\n── 过短的句子等于没说');
{
  const v = voiceOf({ stance: { side: 'wait' } });
  const r = checkVoice({ summary: '再等等', why: [], observations: [] }, v);
  check('六个字判 too-short', r.issues.some((x) => x.code === 'too-short'), JSON.stringify(r.issues.map((x) => x.code)));
}

console.log('\n── 提示词那一段');
{
  const b = voiceBlock(voiceOf({ stance: { side: 'build' } }));
  check('带上结论名', /结论是「建仓」/.test(b), b.split('\n')[0]);
  check('带上该说清什么', /该说清：/.test(b), '');
  check('带上不许出现什么', /不许出现：/.test(b), '');
  check('带一个参考写法', /参考写法/.test(b), '');
  check('没有结论时给空串', voiceBlock(null) === '', JSON.stringify(voiceBlock(null)));
}

console.log('\n── 空输入不能炸');
{
  check('checkVoice(null, null) 也算通过', checkVoice(null, null).ok === true, '');
  check('只有 summary 也能判', typeof checkVoice({ summary: '收盘站上 K.entry 再谈' }, voiceOf({ stance: { side: 'wait' } })) === 'object', '');
}

// 例子里的编号必须真的存在：模型会照着例子抄，抄出一个不存在的编号就是我们的错
{
  const KNOWN = /^(K|S|W|OP|PD|PV|SD|HZ|LD|INV|OC|DEC|POS|REG|MK|MKT|PE|BB|WT|RG|Q)\./;
  for (const [side, v] of Object.entries(VOICE)) {
    const ids = (v.example.match(/\b(?:K|S|W|PE|OP|PD|PV|SD|HZ|LD|MK|BB|WT|RG|Q)\.[A-Za-z0-9]+/g) ?? []);
    check(`${side}：例子里的编号都长得像编号`, ids.every((x) => KNOWN.test(x)), ids.join(","));
    // 例子用到的编号必须与声明的 idsUsed 一致 —— 声明是为了以后能核对
    const declared = new Set(v.idsUsed ?? []);
    check(`${side}：例子用到的编号都声明过`, ids.every((x) => declared.has(x)), `${ids.join(",")} vs ${[...declared].join(",")}`);
  }
}

console.log(`\n合计 ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
