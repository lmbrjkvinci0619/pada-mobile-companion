# Project Guidelines

## gStack AI Skills (Installed)

gStack provides **55 specialist skills** in `.agents/skills/` for engineering, planning, design, security, QA, and infrastructure. Skills are **automatically triggered** based on natural language patterns in your requests:

| Request Pattern | Auto-Invoked Skill |
|----------------|-------------------|
| "new idea", "worth building", "brainstorm", "pitch" | `/office-hours` |
| "spec", "GitHub issue", "ticket", "backlog" | `/spec` |
| "strategy", "scope", "what should we build" | `/plan-ceo-review` |
| "review architecture", "does this design make sense" | `/plan-eng-review` |
| "design system", "brand", "visual identity" | `/impeccable` (design domain) |
| "bug", "broken", "doesn't work", "error" | `/investigate` |
| "test the site", "find bugs", "check deploy" | `/qa` |
| "review code", "check changes", "diff" | `/review` |
| "ship", "deploy", "PR", "land this" | `/ship` |
| "monitor prod", "post-deploy" | `/canary` |
| "update docs", "document this" | `/document-generate` |
| "security", "OWASP", "vulnerabilities" | `/cso` |
| "health check", "code quality" | `/health` |

**Full list:** See `.agents/skills/CLAUDE.md` for complete skill reference.

## Impeccable Design Skills (Installed)

Impeccable provides **23 design commands** integrated with an automatic **design detector hook** that catches UI anti-patterns in real time:

**Automatic design hook:** After any UI file edit, the Impeccable detector runs automatically and surfaces findings (AI slop patterns, accessibility issues, typography problems, etc.). No prompting needed — issues are caught before they become part of your codebase.

| Command | Purpose |
|---------|---------|
| `/impeccable init` | Set up project design context (PRODUCT.md) |
| `/impeccable critique [target]` | UX design review with heuristic scoring |
| `/impeccable audit [target]` | Technical checks (a11y, perf, responsive) |
| `/impeccable polish [target]` | Final quality pass before shipping |
| `/impeccable distill [target]` | Strip to essence, remove complexity |
| `/impeccable harden [target]` | Production-ready: errors, i18n, edge cases |
| `/impeccable typeset [target]` | Fix typography, hierarchy, fonts |
| `/impeccable layout [target]` | Fix spacing, rhythm, visual hierarchy |
| `/impeccable colorize [target]` | Add strategic color |
| `/impeccable adapt [target]` | Adapt for different screen sizes |
| `/impeccable optimize [target]` | Diagnose and fix UI performance |
| `/impeccable extract [target]` | Pull reusable tokens/components into design system |
| `/impeccable document` | Generate DESIGN.md from existing code |
| `/impeccable live` | Visual variant mode: iterate in browser |

**Design work** is automatically handled by Impeccable. When you describe a design need ("redesign the header", "make the pricing page clearer", "fix the mobile layout"), the system routes it appropriately.

## Integration: gStack + Impeccable

**Routing priority for design requests:**
1. **Visual/UI work** → Impeccable (`critique`, `audit`, `polish`, `typeset`, `layout`, `colorize`, etc.)
2. **Strategy/planning** → gStack (`/plan-ceo-review`, `/plan-design-review`, `/design-consultation`)
3. **Code review/shipping** → gStack (`/review`, `/ship`, `/qa`)

**Shared workflow:**
- gStack handles project planning, code review, testing, shipping, and security
- Impeccable handles all visual design, UX, UI implementation, and design system work
- Impeccable's detector hook runs automatically during code edits, complementing gStack's `/review` and `/ship` quality gates

## Available Skills

| Skill | Path |
|-------|------|
| gStack (55 skills) | `.agents/skills/` |
| Impeccable (23 commands + detector) | `.agents/skills/impeccable/` |

Both are installed at the project level in `.agents/skills/` and are automatically discovered. No manual configuration needed — just describe what you want to do and the system routes it to the right tool.

---

> **gStack skills** handle engineering workflows (review, ship, QA, security, planning).
> **Impeccable skills** handle design workflows (critique, audit, polish, typeset, layout).
> Both auto-trigger based on request patterns. Use `/impeccable <command>` for design tasks, or describe the work naturally and the system routes it automatically.
