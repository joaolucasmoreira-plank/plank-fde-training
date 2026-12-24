# Architecture principles

The 7 rules we hold every new design to, and 4 questions to ask of it. Check a design against them before you build it, and say in its spec which ones it fails and why.

A failed test doesn't forbid a design. It means the design needs a reason, recorded in [the decisions](decisions.md). [The audit](../../docs/architecture.md#audit) shows what each principle costs WorkBot today.

## The principles

A design passes when the statement under **Test** is true.

1. **One deployable, with modules.** Split the code into modules, not into services.
   - **Test:** it ships inside the existing app, or it names what can't run there.
2. **Postgres with JSONB, no document database.** Data whose shape varies goes in a JSONB column.
   - **Test:** it adds no other data store.
3. **Tools to find and read, no retrieval pipeline by default.** Models explore documents as a person would a folder.
   - **Test:** the model reaches documents through `find`, `ls`, `cat` and `grep`, or an eval shows they aren't enough.
4. **Thin routes, plain functions, typed queries.** A route checks its input and calls a function.
   - **Test:** a test can call the logic without a request, and no layer only passes calls on.
5. **One agent, and a second only when an eval shows it helps.** Each agent adds a prompt, dollars and seconds.
   - **Test:** it has one agent, or an eval where the second one wins by more than noise.
   - **Security counts too:** no eval shows the value of keeping an agent that reads untrusted pages away from private documents. That is a good reason to fail this test: see [D18](decisions.md#d18-one-agent-investigates-a-request).
6. **Configuration for what varies by customer.** Code is the same for every customer.
   - **Test:** a new customer needs no code change for it.
7. **Boring technology.** Use what we already run.
   - **Test:** it adds no service or package, or it names what the current ones can't do.

## The 4 questions

Answer them for the design, with a number or a name where there is one. [WorkBot's own answers](../../docs/architecture.md#the-4-questions) are the ones to compare with.

1. How many places does a new field touch?
2. What happens when a provider is down?
3. Can one engineer run it all locally?
4. Can an agent regenerate a part from configuration?
