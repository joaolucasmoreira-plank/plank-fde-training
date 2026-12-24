# WorkBot, explained like you're five

What each finished ticket added to WorkBot, in plain words, for someone new to the project.

## One WorkBot, many customers

**Move the customer into configuration (a name tag and a seating chart).** WorkBot now reads who it works for from one file, `content/customer.json`: the company's name, its 6 teams, what each team takes care of, and who gets each kind of document. Before, those facts were scattered over 16 files of code, and most mistakes went unnoticed. Now, if the file sends letters to a team that doesn't exist, WorkBot refuses to start and says exactly what's wrong. To add a team, you write it in that file and publish WorkBot again, and people can then send it requests. Two things are still done by hand: the chat on the live site keeps its old instructions until an admin adds the new ones at `/admin/prompts`, the page that holds them, and a customer whose documents are sorted into different folders needs a few code changes too.

## Not built yet

**Test the research analyst against one agent (a cooking contest).** When you press Investigate on a request, a lead AI on a larger, more expensive model sends up to 2 helpers on a cheaper one to read, then writes the report. This will give the same 17 questions to that team, to one expensive AI working alone and to one cheap AI working alone, have a judge score the answers, and keep the winner by a rule written before the contest: when the scores are too close to call, the cheapest wins.
