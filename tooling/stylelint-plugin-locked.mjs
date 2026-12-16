import stylelint from 'stylelint';

const { createPlugin, utils } = stylelint;

const TIMING_PROPS = new Set(['transition', 'transition-duration', 'transition-delay', 'transition-timing-function', 'animation', 'animation-duration', 'animation-delay', 'animation-timing-function']);
const KEYWORD_EASINGS = /(^|[\s,(])(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)(?=$|[\s,;)])/;
const CALL_EASINGS = /\b(cubic-bezier|steps|linear)\s*\(/;
const ZERO_TIME = /^(?:0|0\.0+)m?s$/;
const COMPOSITOR_PROPS = new Set(['transform', 'opacity', 'clip-path', 'translate', 'scale', 'rotate']);

/** Remove var(...) so token names such as --ease-out are not mistaken for keywords. Handles one nesting level. */
function stripVars(value) {
  return value.replace(/var\((?:[^()]|\([^()]*\))*\)/g, 'VAR');
}

function rawTimeLiterals(value) {
  const hits = [];
  const re = /(^|[\s,(])(-?(?:\d*\.)?\d+m?s)(?=$|[\s,;)])/g;
  for (let m = re.exec(value); m; m = re.exec(value)) if (!ZERO_TIME.test(m[2])) hits.push(m[2]);
  return hits;
}

const motionTokensOnly = 'locked/motion-tokens-only';
const motionMessages = utils.ruleMessages(motionTokensOnly, {
  keyword: (v) => `Bare easing "${v}" is banned. Use var(--ease-out | --ease-in-out | --ease-progress).`,
  raw: (v) => `Raw duration "${v}" is banned. Use var(--dur-1..4).`,
});

const compositorOnly = 'locked/compositor-only-motion';
const compositorMessages = utils.ruleMessages(compositorOnly, {
  property: (p, ctx) => `"${p}" in ${ctx} is not compositor-only. Animate transform, opacity or clip-path only.`,
  all: () => 'transition on "all" is banned. List transform and/or opacity explicitly.',
});

const rule1 = (primary) => (root, result) => {
  if (!utils.validateOptions(result, motionTokensOnly, { actual: primary })) return;
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    if (!TIMING_PROPS.has(prop)) return;
    const value = stripVars(decl.value);
    const kw = KEYWORD_EASINGS.exec(value) || CALL_EASINGS.exec(value);
    if (kw) utils.report({ ruleName: motionTokensOnly, result, node: decl, message: motionMessages.keyword((kw[2] ?? kw[0]).trim()) });
    for (const lit of rawTimeLiterals(value)) utils.report({ ruleName: motionTokensOnly, result, node: decl, message: motionMessages.raw(lit) });
  });
};
rule1.ruleName = motionTokensOnly;
rule1.messages = motionMessages;

function transitionProps(decl) {
  const prop = decl.prop.toLowerCase();
  const value = stripVars(decl.value).toLowerCase();
  if (prop === 'transition-property') return value.split(',').map((s) => s.trim());
  if (prop !== 'transition') return [];
  // shorthand: first identifier of each comma-separated part that is not a time, easing or VAR
  return value.split(',').map((part) => {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    return tokens.find((t) => !/^-?(?:\d*\.)?\d+m?s$/.test(t) && t !== 'VAR' && !/^(ease|linear|ease-in|ease-out|ease-in-out|step-start|step-end)$/.test(t) && !/\(/.test(t)) ?? '';
  }).filter(Boolean);
}

const rule2 = (primary) => (root, result) => {
  if (!utils.validateOptions(result, compositorOnly, { actual: primary })) return;
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    if (prop === 'transition' || prop === 'transition-property') {
      for (const p of transitionProps(decl)) {
        if (p === 'all') utils.report({ ruleName: compositorOnly, result, node: decl, message: compositorMessages.all() });
        else if (p !== 'none' && !COMPOSITOR_PROPS.has(p)) utils.report({ ruleName: compositorOnly, result, node: decl, message: compositorMessages.property(p, 'transition') });
      }
    }
  });
  root.walkAtRules(/keyframes$/i, (kf) => {
    kf.walkDecls((decl) => {
      const p = decl.prop.toLowerCase();
      if (p === 'animation-timing-function' || COMPOSITOR_PROPS.has(p)) return;
      utils.report({ ruleName: compositorOnly, result, node: decl, message: compositorMessages.property(p, `@keyframes ${kf.params}`) });
    });
  });
};
rule2.ruleName = compositorOnly;
rule2.messages = compositorMessages;

export default [createPlugin(motionTokensOnly, rule1), createPlugin(compositorOnly, rule2)];
