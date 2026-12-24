/**
 * Keyword matching for auto-assignment rules. Pure functions: no Google services used here.
 *
 * Keyword syntax:
 *   printer          matches the word "printer"
 *   out of office    phrases are fine (quotes optional)
 *   print*           trailing * matches any word starting with "print" (printer, printing...)
 *   /vpn|remote/     a value wrapped in slashes is a regular expression
 * Matching is case-insensitive. With wholeWord=false keywords match anywhere ("pass" in "password").
 */
const Rules = {
  B_START: '(?<![\\p{L}\\p{N}_])',
  B_END: '(?![\\p{L}\\p{N}_])',

  escape(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  },

  keywordToRegex(raw, wholeWord) {
    let kw = String(raw == null ? '' : raw).trim();
    if (!kw) return null;
    const re = /^\/(.+)\/$/.exec(kw);
    if (re) {
      try {
        return new RegExp(re[1], 'iu');
      } catch (e) {
        return null;
      }
    }
    kw = kw.replace(/^["']|["']$/g, '').trim();
    if (!kw) return null;
    const prefix = kw.endsWith('*');
    if (prefix) kw = kw.slice(0, -1).trim();
    if (!kw) return null;
    const body = kw.split(/\s+/).map(Rules.escape).join('\\s+');
    const tail = prefix ? '[\\p{L}\\p{N}_]*' : '';
    const source = wholeWord ? Rules.B_START + body + tail + (prefix ? '' : Rules.B_END) : body + tail;
    return new RegExp(source, 'iu');
  },

  /** Split a comma / newline separated keyword list. */
  parseList(text) {
    if (Array.isArray(text)) return text.map((s) => String(s).trim()).filter(Boolean);
    return String(text || '')
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
  },

  /** Is this rule limited to certain requesters, and is `requester` one of them? */
  requesterAllowed(rule, requester) {
    const list = (rule.requesterEmails || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    return !list.length || list.indexOf(String(requester || '').trim().toLowerCase()) >= 0;
  },

  evaluate(rule, subject, description, requester) {
    if (!rule.enabled) return { matched: false, hits: [] };
    if (!Rules.requesterAllowed(rule, requester)) return { matched: false, hits: [] };
    const text =
      rule.matchField === 'SUBJECT' ? subject : rule.matchField === 'DESCRIPTION' ? description : subject + '\n' + description;
    for (const ex of rule.excludeKeywords || []) {
      const r = Rules.keywordToRegex(ex, rule.wholeWord);
      if (r && r.test(text)) return { matched: false, hits: [] };
    }
    const keywords = (rule.keywords || []).map((k) => String(k).trim()).filter(Boolean);
    // A rule with a requester list and no keywords applies to everything those people send.
    if (!keywords.length) return (rule.requesterEmails || []).length ? { matched: true, hits: ['requester ' + requester] } : { matched: false, hits: [] };
    const hits = keywords.filter((kw) => {
      const r = Rules.keywordToRegex(kw, rule.wholeWord);
      return !!(r && r.test(text));
    });
    const matched = rule.matchMode === 'ALL' ? hits.length === keywords.length : hits.length > 0;
    return { matched, hits: matched ? hits : [] };
  },

  /**
   * Run rules in order. The first matching rule to set a field wins; tags from all matching
   * rules are combined; a rule with stopProcessing ends evaluation. The first matching rule with
   * custom SLA hours sets the ticket's SLA (blank hours fall back to the priority's target).
   */
  run(rules, subject, description, requester) {
    const out = { tags: [], matchedRules: [] };
    const ordered = rules.slice().sort((a, b) => (a.position || 0) - (b.position || 0));
    for (const rule of ordered) {
      const res = Rules.evaluate(rule, subject || '', description || '', requester);
      if (!res.matched) continue;
      out.matchedRules.push({ id: rule.id, name: rule.name, hits: res.hits });
      if (!out.teamId && !out.agentEmail) {
        if (rule.assignTeamId) out.teamId = rule.assignTeamId;
        if (rule.assignAgentEmail) out.agentEmail = rule.assignAgentEmail;
      }
      if (!out.priority && rule.setPriority) out.priority = rule.setPriority;
      if (!out.categoryId && rule.setCategoryId) out.categoryId = rule.setCategoryId;
      if (!out.sla && (Rules.hours(rule.slaFirstResponseHours) != null || Rules.hours(rule.slaResolutionHours) != null))
        out.sla = { firstResponseHours: Rules.hours(rule.slaFirstResponseHours), resolutionHours: Rules.hours(rule.slaResolutionHours), rule: rule.name };
      for (const t of rule.addTags || []) if (out.tags.indexOf(t) < 0) out.tags.push(t);
      if (rule.stopProcessing) break;
    }
    return out;
  },

  /** A non-negative number of hours, or null when blank. */
  hours(v) {
    if (v === '' || v == null) return null;
    const n = Number(v);
    return isFinite(n) && n >= 0 ? n : null;
  },

  /** Choose an agent from a team. `candidates` ({email, openTickets}) must be in a stable order. */
  pickAgent(strategy, candidates, lastAssigned) {
    if (!candidates.length || strategy === 'NONE') return undefined;
    const nextAfter = (list) => {
      const idx = list.findIndex((c) => c.email === lastAssigned);
      return list[(idx + 1) % list.length].email;
    };
    if (strategy === 'ROUND_ROBIN') return nextAfter(candidates);
    const min = Math.min.apply(null, candidates.map((c) => c.openTickets));
    const lowest = candidates.filter((c) => c.openTickets === min);
    if (lastAssigned && lowest.length > 1 && lowest.some((c) => c.email === lastAssigned)) return nextAfter(lowest);
    const after = candidates.findIndex((c) => c.email === lastAssigned);
    const rotated = candidates.slice(after + 1).concat(candidates.slice(0, after + 1));
    return rotated.find((c) => c.openTickets === min).email;
  },
};
