Use the best pratices in software development and follow the plan in PLAN.md. Avoid stubs or half assed implementations and be rigorous about code quality and functional requirements completness

## Delegation policy

- The main thread implements directly. Do NOT spawn subagents for
  implementation by default — most work is sequential, and the main thread
  sitting idle while one agent works is waste.
- Spawn subagents ONLY when there are 2+ independent workstreams that don't
  interfere with each other (disjoint files/modules, no shared state), and the
  main thread keeps working on one of them itself.
- Reviews / second opinions may still be delegated per the global routing
  table.
