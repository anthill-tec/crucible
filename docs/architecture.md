# Crucible architecture

## Goals

**The primary goal:** one board where the user sees what every agent did, is doing and will do next, and can trust it.

| Id | Goal | How we know |
|---|---|---|
| `truth` | **What the board says is true.** Every figure comes from a report, agrees wherever it is shown, and reads unknown when nobody reported it. | CRs that correct a wrong or disagreeing figure. |
| `whole-story` | **The workflow's whole story is on record.** Plans, runs, gates, agents' sessions, decisions and messages are kept, and outlive the agent that made them. | Kinds of workflow event Model B names that the board can't record. |
| `at-a-glance` | **The user can see where things stand without asking an agent.** What is running, what waits on them, and when a release will land, on a desktop or a phone. | Questions the user has to ask that the board should have answered. |
| `every-stack` | **Any project can report.** Each stack and harness reports the same way, through one client with one set of rules. | Stacks served, and verbs that behave differently between clients. |
| `safe-release` | **A release ships only after the checks and the user agree.** No finding is passed over, and none is answered for the user. | Releases that needed a patch for something a gate should have caught. |
| `light` | **Crucible stays out of the way.** It installs in one step, never loses data in an upgrade, and costs the workflow little time. | Gate minutes per CR, and upgrades that needed repair by hand. |

Crucible records and shows. It never acts, and judges no agent or model. That is a principle that bounds every goal, not a goal.

The user approved these goals on 2026-12-23. A CR declares the goal it serves by its id: `cr-plan --cr <cr> --goal <id>`.
