// Monthly loan limit API (PIN-guarded like every Orbit route). Figures are always computed in loanlimit.js / smart.js; an AI model is only ever
// asked to choose inside the band the maths allows, and only when this person may use AI and a provider answers.
import { v, allowKeys } from '../../../../shared/validate.js';
import { badRequest } from '../../../../shared/errors.js';
import { parseMoney, MoneyError } from '../money.js';
import { makeLoanLimitOps } from '../loanlimit.js';

export function loanLimitRoutes({ router, s, store, guard, P }) {
  const ops = makeLoanLimitOps(store), use = (h, o) => guard('finance.access', h, o), { col } = store;

  // One model call, built from the person's own AI settings (shared key or their own). Returns null when AI is not an option for them.
  async function aiFor(user) {
    if (!s.ai?.orchestrator || !(await s.permissions.can(user, 'finance.ai'))) return null;
    const o = s.ai.orchestrator, lim = s.limiters?.ai?.hit(`loanlimit:${user.id}`);
    if (lim && !lim.allowed) return null; // too many AI calls just now: the formula answers instead, nobody is turned away
    return async ({ system, prompt }) => {
      const cred = await o.credentials(user, await o.profileDoc(user)); // same provider, model and key rules as Nebula; throws when none is set up
      if (cred.source === 'shared') await o.addUsage(user, 1, 0);
      let out; try { out = await cred.impl.chat({ apiKey: cred.apiKey, model: cred.model, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }], tools: [] }); } catch (e) { throw o.mapError(e, cred.source); }
      if (cred.source === 'shared' && out.usage?.totalTokens) await o.addUsage(user, 0, out.usage.totalTokens);
      return String(out.content || '');
    };
  }

  router.add('GET', `${P}/loan-limit`, use(async ({ user }) => ops.get(user)));

  // Preview for the "Record borrowed money" form: what would happen if this much were borrowed now.
  router.add('GET', `${P}/loan-limit/check`, use(async ({ user, query }) => {
    const st = await col.settings.get(user.id), currency = query.get('currency') || st.currency;
    let principalMinor; try { principalMinor = parseMoney(query.get('amount') || '', currency, st.customCurrencies); } catch (e) { if (e instanceof MoneyError) throw badRequest(e.message, 'invalid_amount'); throw e; }
    return ops.evaluate(user, { principalMinor, currency, startDate: query.get('startDate') || null });
  }));

  router.add('POST', `${P}/loan-limit/calculate`, use(async ({ user, body }) => {
    const b = allowKeys(v.object(body ?? {}), ['recalculate', 'useAi']);
    for (const k of ['recalculate', 'useAi']) if (k in b && typeof b[k] !== 'boolean') throw badRequest(`${k} must be true or false`, 'validation_error');
    return ops.calculate(user, { aiAsk: b.useAi === false ? null : await aiFor(user), recalculate: b.recalculate === true });
  }));

  router.add('PATCH', `${P}/loan-limit`, use(async ({ user, body }) => ops.setPrefs(user, allowKeys(v.object(body), ['guardrailMode', 'allowOverride']))));
}
