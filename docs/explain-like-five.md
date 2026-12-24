# WorkBot, explained like you're five

What each finished ticket added to WorkBot, in plain words, for someone new to the project.

## One WorkBot, many customers

**Move the customer into configuration (a name tag and a seating chart).** WorkBot now reads who it works for from one file, `content/customer.json`: the company's name, its 6 teams, what each team takes care of, and who gets each kind of document. Before, those facts were scattered over 16 files of code, and most mistakes went unnoticed. Now, if the file sends letters to a team that doesn't exist, WorkBot refuses to start and says exactly what's wrong. To add a team, you write it in that file and publish WorkBot again, and people can then send it requests. Two things are still done by hand: the chat on the live site keeps its old instructions until an admin adds the new ones at `/admin/prompts`, the page that holds them, and a customer whose documents are sorted into different folders needs a few code changes too.

## Requests

**Test the research analyst against one agent (a cooking contest).** When you press Investigate on a request, WorkBot reads the company's documents, and any web page the request links to, then writes a report. A lead AI on an expensive model used to do this with up to 2 helpers on a cheap one. We gave the same 17 questions to that team, to one expensive AI alone and to one cheap AI alone, and a judge scored the answers. The scores were too close to call, so the cheapest won, by a rule written before the contest: one cheap AI now does the whole job, for about a tenth of a cent a question instead of a whole cent, in about 7 seconds instead of 17. Each company document a report cites is now a link you can click. The contest had only short questions about documents, so we don't know yet how the three compare on harder ones or on reading the web.
