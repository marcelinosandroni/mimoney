# 🧠 APP-STACK (which stack this app uses)

> **Stack pointer.** The agent reads this file and opens the matching rules document.
> Editing this file is **automatic** (it's project configuration). Editing the rules
> themselves is **not**.

---

## 🎯 Active stack

| Role | Stack | Rules document |
| --- | --- | --- |
| **App (frontend + backend)** | **Next.js 16** (16.5.x) — App Router | [stacks/next.md](./stacks/next.md) ⭐ **DEFAULT STACK** |
| **UI library** | shadcn/ui + Tailwind CSS v4 | [stacks/shadcn.md](./stacks/shadcn.md) · [stacks/tailwind.md](./stacks/tailwind.md) |
| **Language** | TypeScript (strict) | [stacks/typescript.md](./stacks/typescript.md) |
| **Output language** | English | [stacks/language.md](./stacks/language.md) |
| **Database + Auth** | **Supabase** (Postgres + Auth + RLS) | [stacks/supabase.md](./stacks/supabase.md) |
| **Validation** | Zod | [stacks/typescript.md](./stacks/typescript.md) |
| **Tests** | Vitest + Playwright | [stacks/testing.md](./stacks/testing.md) |
| **Extra backend** | Plain Node.js (MCP stdio entrypoint, scripts) | [stacks/node.md](./stacks/node.md) |
| **AI / LLM** | not used | — |
| **Deploy** | Vercel | [stacks/ci.md](./stacks/ci.md) |
| **Design** | Carbon theme (dark-only, kit default, `DESIGN.md` tokens) | [DESIGN.md](./DESIGN.md) |
| **Versioning** | Git + Conventional Commits | [stacks/git.md](./stacks/git.md) |

**Not used:** Prisma ORM (replaced by Supabase SQL migrations + typed client) and
npm (package manager is **pnpm**; Node 22 LTS via `.nvmrc`).

---

## 🔀 How to switch this app's stack

1. Edit the table above with the real stack for this project.
2. If you use a stack that has no document here, create `SDD/stacks/<stack>.md`
   following the pattern of the others.
3. **Do not** edit `AGENTS.md` §1 (which points at the default doc) without asking the
   human first.

> While `APP-STACK.md` points at `stacks/next.md`, the template's default stack is
> Next.js.