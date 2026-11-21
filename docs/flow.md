# Flow

How to use Halvard, from install to merge, by hand or through the [factory](#factory). VS Code draws the diagrams in the Markdown preview with the Markdown Preview Mermaid Support extension; GitHub draws them as is.

```mermaid
flowchart TD
    install["Install the plugin, restart sessions, approve hook trust"] --> configured{"Repo has .halvard.json?"}
    configured -- no --> setup["Run halvard-bootstrap for stack rules and skills, then halvard-setup: set the gate, commit .halvard.json"]
    setup --> ask
    configured -- yes --> ask["Describe the task, or call /halvard with it"]

    ask --> mode{"Team run?"}
    mode -- "no, solo" --> start["Agent runs task-start: clean tree, feature/ or fix/ branch, docs/tasks/id.md"]
    mode -- "yes, in Herdr" --> team["Summon the hall, ask the lead pane for halvard-team: lead, dev, reviewer"]
    team --> start

    start --> size{"Substantial or unclear?"}
    size -- yes --> grillq{"Decisions still open? Agent offers halvard-grill"}
    grillq -- "yes, grill" --> grill1["Rounds of numbered questions with recommended answers; answers go to the task, GLOSSARY.md or the decision log"]
    grill1 --> plan
    grillq -- "no, or skip" --> plan["Agent writes acceptance criteria and plan, then stops"]
    plan --> read{"You read the plan. Correct?"}
    read -- no --> plan
    read -- yes --> build
    size -- "no, small fix" --> build["Agent implements and updates task notes"]

    build --> gate{"Gate passes?"}
    gate -- no --> build
    gate -- yes --> review{"Review by the other harness passes?"}
    review -- "blocked, round 1" --> fix["Agent fixes once, each blocking finding from a test that fails on its trigger, reruns gate, asks for re-review"]
    fix --> review
    review -- "blocked again" --> more{"You allow another round with a reviewExceptions entry?"}
    more -- yes --> build
    more -- no --> open["Task stays open; you resolve the remaining findings"]
    review -- yes --> done["Agent marks the task done and shows the diff"]
    done --> retro{"Run the offered retro?"}
    retro -- yes --> grill["halvard-retro reads workflow events, grills you per finding, appends the retro log"]
    grill --> ship
    retro -- no --> ship["You approve commit, then merge and push, each with its own yes"]

    build -. "switch harness" .-> handoff["halvard-handoff, then task-resume in the new tool"]
    handoff -.-> build
```

## New service

Starting a service from an empty folder adds steps before the flow above. Bootstrap and setup write configuration only, so the gate cannot pass until the first task scaffolds the service.

```mermaid
flowchart TD
    init["Create the folder, git init, empty first commit on main"] --> branch["Switch to a working branch; the guard refuses bootstrap writes on protected branches"]
    branch --> stacks{"stacks set in personal config?"}
    stacks -- no --> setstacks["Set stacks to your records checkout, restart the session"]
    setstacks --> investigate
    stacks -- yes --> investigate["Optional: agent investigates the requirement and neighbouring services, writes findings and open questions"]
    investigate --> choose["You pick the stack"]
    choose --> record{"Record exists?"}
    record -- no --> newrec["halvard-bootstrap asks the new-stack questions and writes the record; you commit it in the stacks checkout"]
    newrec --> bootstrap
    record -- yes --> bootstrap["halvard-bootstrap: answer the open choices; writes the AGENTS.md stack section, CLAUDE.md, skills and stack entry"]
    bootstrap --> setup["halvard-setup: review the proposed gate, then apply it"]
    setup --> commit["You review and commit the configuration, then fast-forward main"]
    commit --> scaffold["First task: /halvard scaffold the service until the gate passes"]
    scaffold --> features["Each feature after that follows the flow above"]
```

The empty first commit matters: in a repository without commits, `setup` proposes the current branch as base.

## Factory

The factory runs the same flow for each brief in the backlog folder, without you at the keyboard. You stay at two points: approving plans and merging. See [Factory](factory.md).

```mermaid
flowchart TD
    brief["Write backlog/id.md"] --> plan["factory plan: read-only plan run"]
    plan --> read{"You read plan.md. Approve?"}
    read -- no --> brief
    read -- "yes: factory approve id" --> build["factory build: fresh worktree, headless agent, 2 or 3 jobs at once"]
    build --> gate{"Runner's gate passes?"}
    gate -- "no, fix pass left" --> build
    gate -- yes --> review{"Review by the other harness passes?"}
    review -- "blocked, fix pass left" --> build
    review -- yes --> ship["task-done, commit, push, draft pull request"]
    ship --> merge["You review and merge"]
    gate -- "no, none left" --> parked["Parked with the reason; build again after fixing the brief"]
    review -- "blocked in round 2" --> parked
```
