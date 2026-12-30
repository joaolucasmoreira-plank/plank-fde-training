# The language of the rules

The rules that clean contacts and tickets, and flag invoices, are written in a small language of our own. The product's are in [`content/rules.rules`](../content/rules.rules), and each customer's in `content/customers/<id>.rules`. [`src/lib/rule-language.ts`](../src/lib/rule-language.ts) reads and prints it. [What each rule does](data-layer.md#the-rules), and how to add one, is in the data layer's page.

## The kinds of rule

Every rule has a name, what it's on and what to do. Some also have a condition.

Write a phone in the international format:

```rules
rule phone-format
  on contact phone
  do format-phone
```

Name a contact's company after the domain of its email. `except`, which can be left out, lists the domains that name no company:

```rules
rule company-from-email
  on contact company
  do name-from-email except "gmail.com", "outlook.com"
```

Give a ticket the team that one of its labels names:

```rules
rule team-from-label
  on ticket team
  do take-label
```

Give it a team when its title has one of the words, each in lowercase:

```rules
rule team-finance
  on ticket team
  when title has "invoice", "refund"
  do set finance
```

Have a person check an invoice whose total is over a limit, and say why. `by` names the role that checks it. Without it, any admin does:

```rules
rule large-invoice
  on invoice total
  when over 5000
  do review by finance-lead because "Over 5,000, so the finance lead should check it."
```

## The grammar

In BNF: `::=` defines a name, `|` separates choices, and what is in double quotes is written as it is. `""` is nothing, and `<any>` is any character.

```bnf
<file>     ::= "" | <rule> <file>
<rule>     ::= "rule" <name> "on" <body>
<body>     ::= "contact" "phone" "do" "format-phone"
             | "contact" "company" "do" "name-from-email" <except>
             | "ticket" "team" "do" "take-label"
             | "ticket" "team" "when" "title" "has" <texts> "do" "set" <name>
             | "invoice" "total" "when" "over" <number> "do" "review" <by> "because" <text>
<except>   ::= "" | "except" <texts>
<by>       ::= "" | "by" <name>
<texts>    ::= <text> | <text> "," <texts>

<name>     ::= <letters> | <letters> "-" <name>
<letters>  ::= <letter> | <letter> <letters>
<letter>   ::= "a" | "b" | ... | "z"
<number>   ::= <digits> | <digits> "." <digit> | <digits> "." <digit> <digit>
<digits>   ::= <digit> | <digit> <digits>
<digit>    ::= "0" | "1" | ... | "9"
<text>     ::= '"' <chars> '"'
<chars>    ::= "" | <char> <chars>
<char>     ::= '\"' | '\\' | <any>
```

What BNF can't say:

- **Spaces:** they separate words, and so do line breaks and comments, as many as you like. There are none inside a name or a number.
- **Comments:** `#` starts one, outside quotes, and it ends with the line. Printing rules drops them.
- **Keywords:** the words in double quotes above can't be names. A longer name can contain one, such as `team-from-label`. So a team or a role called `review` can't be named in a rule.
- **Numbers:** a limit is an amount of money, so it has 2 decimals at most, and no thousands separator.
- **Quoted text:** `\"` is a quote and `\\` a backslash. Any other backslash stays as written, so `"\d"` is `\d`. The text can't go past the end of its line, or have a quote without a backslash.
- **An empty file** means no rules.

## When a file is wrong

The build fails, and so does every program that reads the rules, with the file and the place:

- **A typo** stops the reading there: `content/rules.rules is wrong. Line 6, column 6: expected "format-phone".`
- **A wrong name or value** is reported where its rule starts, all of them at once: `content/customers/fieldstone-supply.rules is wrong. Line 4, column 1: There is no team "legal".` So is a repeated rule, a word that isn't one lowercase word, a domain that isn't one and an empty reason.

[D27](../brain/architecture/decisions.md#d27-the-rules-have-a-language-of-their-own) says why the rules have a language, and why Ohm reads it.
