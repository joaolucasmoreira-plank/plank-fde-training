# WorkBot, explained like you're five

What each finished ticket added to WorkBot, in plain words, for someone new to the project.

## One WorkBot, many customers

**Move the customer into configuration (a name tag and a seating chart).** WorkBot now reads who it works for from one file, `content/customer.json`: the company's name, its 6 teams, what each team takes care of, and who gets each kind of document. Before, those facts were scattered over 16 files of code, and most mistakes went unnoticed. Now, if the file sends letters to a team that doesn't exist, WorkBot refuses to start and says exactly what's wrong. To add a team, you write it in that file and publish WorkBot again, and people can then send it requests. Two things are still done by hand: the chat on the live site keeps its old instructions until an admin adds the new ones at `/admin/prompts`, the page that holds them, and a customer whose documents are sorted into different folders needs a few code changes too.

## Requests

**Test the research analyst against one agent (a cooking contest).** When you press Investigate on a request, WorkBot reads the company's documents, and any web page the request links to, then writes a report. A lead AI on an expensive model used to do this with up to 2 helpers on a cheap one. We gave the same 17 questions to that team, to one expensive AI alone and to one cheap AI alone, and a judge scored the answers. The scores were too close to call, so the cheapest won, by a rule written before the contest: one cheap AI now does the whole job, for about a tenth of a cent a question instead of a whole cent, in about 7 seconds instead of 17. Each company document a report cites is now a link you can click. The contest had only short questions about documents, so we don't know yet how the three compare on harder ones or on reading the web.

**Stop an investigation from leaking a document's words (a sealed envelope).** WorkBot reads private company documents and outside web pages in the same job, so a sneaky page could try to trick it into passing secrets along. We closed 2 ways to do that. WorkBot now opens the web pages a request links to, 10 links at most, before the AI starts reading, so the AI can't send a signal by choosing which ones to open. And a report on a request's page only has clickable links to WorkBot's own pages and to pages it really used; any other link is plain text. One tiny hint is still possible: which of the pages it used the report links to, if someone clicks.

## How we build it

**Record the one-agent migration and the architecture principles (house rules on the fridge).** This one is for the people and coding agents who build WorkBot, so nothing changes on screen. We wrote down 7 rules for new designs, such as "use one agent, unless a test shows a second one helps", each with a check that a design passes or fails. There are also 4 questions to ask of any design, such as "What happens when a provider is down?". We also wrote down 2 big choices from the same day, with the numbers behind them and how hard it would be to change our minds: one AI now looks into requests instead of 3, and each customer's details live in one file.

**Decide how WorkBot reaches each customer system (a route map before the trip).** WorkBot can't yet reach the other systems a company uses, so before building that, we wrote down the way to each one. The first will be the ticket list, kept in GitHub, a website where teams track work. The plan has 3 steps:

1. **Ask:** you tell the chat what to file, and it shows you the exact ticket.
2. **Confirm:** nothing is sent until you say yes.
3. **Copy:** every hour, WorkBot copies new and changed tickets into its own database, so the chat can search them.

Every ticket will carry the name of one shared account, not yours. The calendar, email and chat apps have a likely route too, but no date. This is only the plan: none of it is built yet.

**Connect to GitHub's MCP server (a phone line that only listens).** WorkBot now has a line to GitHub, the website where the customer's tickets will live. It uses MCP, a common way for AI apps to reach other tools. For now the line only listens: WorkBot can read tickets, but can't write or change any. We tried it on 5 made-up tickets: connecting takes about half a second, and reading them about 1 second. Nothing in the app uses the line yet, so you won't see a change. Copying tickets into WorkBot and filing new ones from the chat come later.
