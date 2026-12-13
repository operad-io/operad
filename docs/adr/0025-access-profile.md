# ADR 0025: The Access Profile

Status: accepted

## Background

Generated steps and conversations run agents that can read files and run commands. A sandbox shell is the real boundary; until it exists, and beside it afterwards, a profile of forbidden paths and dangerous commands is the guardrail. The profile is not a boundary: it holds back mistakes and the common abuse, and the sandbox shell is what contains an agent that tries to leave. Rules that proved right in OpenClaw's approval layer are taken directly.

## Decisions

### D1: The access profile is operad's own JSON

It is a JSON document with a Schema, attached to a flow, a conversation or a repository's settings. It holds lists of denied and asked-about paths and commands, and of paths a read may reach under a denied directory (`readPaths`); a write there stays denied. A path is compared as the disk reads it: a file system that ignores case treats a differently cased path as the same one. The kernel does not interpret it; it hands it to the harness step (ADR 0010 D3).

### D2: Enforcement belongs to the harness plugin

Each harness translates the profile into its own mechanism: `radian` (not shipped, ADR 0012 D6) into the `session/request_permission` requests of `radian acp`, which the harness answers from the profile; `claude` into `canUseTool`, where the deny and ask rules are judged (ADR 0024 D6); a command adapter that has no permission mechanism accepts only deny rules and refuses a profile that has `askCommands`. A field a harness cannot translate is declared unsupported in its declaration, and the run is refused at start instead of the field being ignored. radian is started with `--approval always --profile full`, so its own tier does not decide a call the profile has a rule for; each permission request is judged by the same matcher, and a deny, an ask and a one-time grant all work as they do in the other harnesses.

### D3: Four rules taken from OpenClaw

- An approval can only tighten the configuration, never loosen it.
- "Always allow" binds the exact argv and working directory; another directory is a new question.
- Inline code (`bash -c`, `python -c`, `node -e`, `osascript -e`, `find -exec`, `xargs`) is matched again by its inline content, and when it cannot be matched it is asked about.
- Every part of an `&&`, `;` or `|` chain must pass.

What the shell matcher cannot see is asked about, not allowed; a task worker and a chat at `full` are the exceptions (D8 and D9).

### D4: An ask is a pending item

An ask is a pending item whose object is the conversation or the task; any client (phone, Telegram, command line) can answer it. There are three answers: `allow_once`, `allow_always` (bound to argv and working directory) and `reject_once`. These are a permission ask's answers; an open question a worker asked is a form (ADR 0008 D7) and takes its own text and choices instead.

### D5: Secrets do not enter a step

A scoped secret is injected by the harness or a fetching step at the boundary into the specific HTTP call; the step's environment holds no bare secret, and the path rules keep it from reading a secret file.

### D6: The sandbox shell is the second layer

The profile is a guardrail, not a boundary. When a sandbox shell wraps any command, the profile becomes the shell's input, in the same format.

### D7: `allow_always` is written into a user layer file

The user layer is a JSON file with a Schema that a person can open, edit by hand and undo by deleting a line; every conversation and harness reads the same file. Each entry binds the exact command (or tool plus path) and working directory, only releases a call that would otherwise be asked about, and never touches a deny rule. The worktree question of a read-only chat uses the same answer, so an `Always allow` there writes this entry and releases that exact call in every chat. The answer itself is the answer to a pending item, and the history records who, when and in which conversation; the rule is not written into the fact log, and the kernel still does not interpret the profile.

### D8: A chat's access level composes its profile

A chat's access level is one of `plan`, `ask`, `edits` and `full`. It is a field of the access profile, `level`, so every harness receives the same profile and judges it with the same matcher. The level adds asks to the profile. A deny, a secret rule and a `readOnly` rule always win. `plan`, `ask` and `edits` also keep the profile's own `askCommands` and `askPaths`; `full` asks nothing, so those asks and the outward-write questions do not apply there.

- `plan`: the working directory is read-only, as `readOnly: true` is today. A write there and a command not known to only read ask.
- `ask`: every write and every command not known to only read asks.
- `edits`: a write inside the working directory does not ask, except to claude's own configuration there (D13); a write outside it asks, and a command not known to only read asks. It is the level a bot chat starts at unless the bot sets another (ADR 0026 D15).
- `full`: the level adds no ask, and the profile's own `askCommands`, `askPaths`, unlisted MCP tools and outward-write questions do not ask either. A `denyCommands` or `denyPaths` match still refuses, a `readOnly` working directory still asks about a write or a command not known to only read, and a write under `readPaths` still asks. A command the matcher cannot follow — inline code, a shell expansion, a path after a directory change it cannot follow — runs without a question, unless a deny plainly matches what the matcher can see (a `denyCommands` part or a `denyPaths` path). Inline code that would be refused while `denyCommands` is set and no `askCommands` is set is allowed too, unless the same plain deny matches. `plan`, `ask` and `edits` keep asking about a command the matcher cannot follow.

A level is composed into the profile by `@operad-io/access-match`; the kernel does not interpret it. `claude`, `pi`, `grok` and `radian` carry every level and declare `level` among the profile fields they enforce (ADR 0022 D17 for `grok`). `codex` carries none: a reply at any level is refused at its start with a message naming the level, never answered with the level ignored.

`grok` has one limit the others do not, and it is the person's own setting rather than a field of the profile: Grok reads `allow` rules from the person's `~/.claude` and `~/.grok` settings, and the grants its own interface saved, before it asks, and no run can turn those off. Such a rule can let through a call the profile would have asked about. The harness turns every deny into Grok's own `--deny` rule, which its own docs put above every allow rule whatever the source; a level that forbids a write in the working directory is a `--deny` rule too, and so is a command Grok runs unasked although it writes (`mkdir`, `touch`, `git branch`) below `full`. A deny and a `plan` or `readOnly` write therefore hold against the person's own rule. Two things remain: what a person's rule can still let through is an ask, and a deny whose text Grok's rules cannot spell (a pipeline, a word that must equal a whole path) holds only at a permission request. ADR 0022 D17 states the same.

The level is read for each call, not once per reply. A `chat:access` change while a reply runs applies to every call that reply makes after the change, in every harness that takes an access profile; a lowering applies the same way, so a call at `full` that comes after a change to `ask` asks. A question that is open when the level changes is checked again under the new level; when the new level would not ask it, it is answered `allow_once` and the question's history note is the level's own title.

The user-visible names are `Plan only`, `Ask each time`, `Accept edits` and `Full access` (Chinese: 仅规划, 逐次确认, 自动接受编辑, 完全访问), under the menu title `Access` (权限模式). Each level has a short description in the chat action's information; `full` says that it skips every question while a deny still refuses and a read-only working directory still asks.

### D9: One built-in default, which can only be tightened

The default profile lives in `@operad-io/access-match`, beside the matcher and free of engine internals, as `defaultAccess()`. Every chat and every generated step starts from it. A bot adds the operad home, its skills and the repositories it knows; a repository chat adds its read-only main clone and its skills; a flow may add rules to a step it generates. Each addition appends to the default's deny and ask lists and may turn `readOnly` on; none removes a default deny, and an added ask still applies below `full`. The access level is composed after the additions: `full` keeps the default's deny rules while the default's and added ask rules do not apply. A harness applies the default to a generated step that names no profile. The default is shipped with operad; this decision does not add another file a user could replace it with.

A dev task is the exception: every agent it runs — the worker, the reviewer, the integration's conflict fixer — starts from the default's deny rules but not its ask rules, so the inline-code ask those rules trigger does not stop a scripted edit. Each works in its own worktree and the change reaches main only through checks, review and a merge. A flow profile still adds: it cannot remove a default deny, and its own asks still hold. Chats and other generated steps keep the default at levels below `full`, asks included; at `full` only its deny rules and `readOnly` apply. A task's step is never stopped because of the default: a command the matcher cannot follow (inline code, a shell expansion, a path after a directory change it cannot follow) is allowed for it, where a chat below `full` would be asked or refused, and a chat at `full` has the same rule (D8); only a plain match of a deny refuses it. No person is there to answer a task's question, and its change still passes checks, review and a merge.

### D10: A run no person started asks before every outward write

A run is **person-started** when a person wrote a message in the run's chat
(`personStarted` in `@operad-io/harness-process`). Every other run — a schedule,
a webhook, incoming mail, another event — is a background run. In a background
run below `full`, an **outward write** asks a person before it happens. At
`full`, D8 leaves only a deny, `readOnly` and a write under `readPaths`, so an
outward write does not ask.

An outward write is a message, mail or post sent out; a `git push`; or a write
call to an outside service. It is not outward when it goes to one of the owner's
own channels (the Telegram chat the owner talks to operad through, the desktop
and iOS clients) or to any target named in the profile's allowlist.

The question is a pending item (D4, ADR 0008). Its prompt names the target as a
person reads it — who, which channel or conversation, which repository and
branch, which service — and carries the whole content being sent. Its choices
are `send_once`, `allow_target` (`Send once`, `Always for this flow and target`)
and `reject_once` (`Reject`); D12 says what the middle choice records. In a
background run the chat's exact-call `alwaysAllow` (D3) does not count: the
pending item asks even when the same exact call was allowed in a chat. The
allow-always user layer is still not read or offered in such a run; only the
target grants of D12 lift the question.

Every path is judged the same way, not only a tool call an agent makes through
a harness: a plugin step or action that sends or calls out by itself goes
through the same check.

### D11: How an outward write is recognised

The profile has two more fields:

- `outwardCommands` is a list of command rules in the shape of `askCommands`
  (`git push`, `gh pr create`, `gh issue comment`, `curl`, `wget`, `mail`,
  `sendmail`, …). A matching `bash` part is an outward write in a background
  run. The target is read from the command where it can be: `git push origin
  main` names `origin/main`; a `curl` write names its URL; a mail command names
  its recipients; otherwise the whole command is the target. A `curl` without a
  write method or body, and a command whose own write shape is not recognised,
  is not outward.
- `outwardAllow` is a list of target strings a background run may write to
  without asking: a channel and conversation (`telegram:123`), an address, a
  repository and branch (`origin/main`), or a service. The list holds `owner`
  for the owner's own channels; a plugin marks a write to one of those with
  `owner: true`, so a digest to the owner's Telegram does not ask while a
  message to another chat does. A target is matched exactly.

A plugin step or action that writes outward declares it in its plugin
declaration: `reachesOutside: true` and `outward(input)`, a function that names
the target and content of one call (`OutwardWrite` in the engine types:
`channel`, `mail`, `post`, `repository`, `service` or `command`). A step or
action that marks itself as reaching outside but names no target counts the
whole call as an outward write, so nothing about it can be allowlisted and it
asks. The kernel carries these two fields because a step and an action are
declared to the kernel; it reads no meaning into them. The matcher, the
question and the guard live in `@operad-io/access-match`, and a plugin calls
that guard before it sends.

An MCP tool not on the profile's `allowMcp` list already counts as a write. In a
background run that write is also outward, with the service and tool as its
target (`mcp <server>.<tool>`); a tool the allowlist names is not outward. The
check has the same place the bot guard already has in front of a server's tools.

`@operad-io/harness-process` sets `background: true` on the profile it hands a
worker when no person started the run. Below `full`, the matcher then treats an
outward command or MCP call as an ask, and the host turns it into the pending
item of D10. At `full` the flag adds no outward question. The harness flows that
carry a question to a `wait_person` keep their existing permission choices; a
question answered while the step is alive uses `send_once`.

What was looked at: the Telegram senders (replies, commands, pending items, progress) are a source plugin, not a step or action, and every target is a chat that a listed owner user opened with operad, so they are owner channels and not outward. A bot proposal writes only local files, and only after a person approves it. A chat reply goes to the chat's own bound channels, also owner channels. `shell/command` and `shell/check` declare `reachesOutside` and guard each line; `dev/integrate` declares it and guards its push with the repository and main branch as the target. This decision does not cover the paths that start a process without the profile: `shell/probe`, the other git and editor commands of `dev`, and a bot's MCP server start.

### D12: A target grant binds a flow definition and one outward target

The third answer, `allow_target`, records a grant instead of answering only this
write. A background run of the same flow after the answer, writing to the same
target, does not ask; another target asks; a changed flow definition asks
again.

The grant is bound to the flow's definition identity, never to the content that
is sent: a daily digest with new text each day to the same chat stays allowed.
The identity is a generated id kept beside the digest of the definition last
seen. Every time the digest differs from that last digest a new id is made, so
an edit asks again even after it is reverted, because reverting is another
change from the digest last seen. A grant entry carries the flow name, that
identity, the outward kind, the exact target, who answered and when.

The grants are access data, not kernel data, and live in
`$OPERAD_HOME/access-grants.json`, the user layer beside `access-user.json`.
The file is JSON with a Schema, hand-editable, written under the platform file
lock and replaced whole. It lives in `@operad-io/access-match`, not in the
harness package that owns `access-user.json`, because the shell and dev steps
call the outward guard there without loading a harness; `guardOutward` both
checks a grant and records one. A file that cannot be read is reported by the
step and treated as empty.

The owner lists and removes grants through the `allow` action on a repository,
which the owner already reaches through `dev`: `operad dev:allow` lists them
and `operad dev:allow <repo> --target <target>` removes the grants of one
target (optionally only one flow's). The same action is reachable through the
HTTP and MCP action paths, so a client can show the list. A removed grant
asks again on the next write. The action and its output use the existing word
`allow`; they add no user word.

The exact-call `allow_always` of D3 still does not count in a background run,
whether it was answered in a chat or earlier for the same call. Only these
target grants lift the background question.

### D13: Files that can run a command are held back inside the working directory

A level that lets writes pass inside the working directory must not let one of them become a command that runs outside the profile. Three rules, all in `@operad-io/access-match` and so the same for a bot chat, a repository chat and every harness that takes the profile:

- **Git configuration and hooks.** The default's `.git/config` and `.git/hooks` denies count at any depth below the working directory, not only at its top, at every level and for reads as well as writes, with no regard to letter case.
- **Git directories.** At `plan`, `ask` and `edits`, every write to a `.git` directory or file is refused, in every directory the call may write and not only below the working directory. A shell command not known to only read that names such a path counts as a write, except a path named as the value of `--exclude`, `--exclude-dir`, `--exclude-from` or `--glob`, which is an exclusion and not a write. Reading stays allowed. A refusal is not a question, and an always-allowed entry does not lift it.
- **Claude's configuration.** At `edits` and below, a write to anything in a `.claude` directory, or to an `.mcp.json`, at any depth below the working directory asks. claude reads these when a bot uses the owner's own settings (ADR 0030 D9), and they can name hooks, allow rules and servers.

operad's own git calls do not trust a directory an agent writes in. Every git call of the memory plugin turns off the file monitor, hooks, commit signing, signature display, automatic maintenance, external diffs, text conversions, and the filters and configured hooks of the repository's own settings; the filters of the person's global settings stay. A filter turned off is marked required, so git refuses a file that needs it instead of storing it unfiltered. Every git call of `dev` turns off the file monitor, external diffs and text conversions. `dev` keeps hooks and filters: they are the repository owner's, and dev's commits and pushes depend on them.

These rules are lexical, like the rest of the matcher. They do not see a bare repository laid out under another name, a link that leads into a git directory, or a file a program writes once a person has let it run.

### D14: Reading a web page is a read, and the operad `read` tool does it

An agent has to read a link a person gives it. The operad tool `read` (ADR 0038 D6) therefore also takes an `http` or `https` address as its `id` and returns the page as text. It is one tool for every agent that takes operad's tools, so a harness needs no code of its own: `pi` has no web tool of its own and gets this one, while `claude` and `codex` also keep their own (`WebFetch` and `WebSearch`; codex's hosted `web_search`). operad offers no web search: a search service needs an API key, and operad does not read search result pages in its place.

A fetch is a read, not an outward write (D10, D11). The access profile has no field for the network, and operad's tools are outside its rules (ADR 0023 D7, ADR 0024 D6), so this read asks nothing at any level, in a background run too, and `denyCommands` entries such as `curl` do not apply to it. `claude`'s `WebFetch` is already judged the same way. The consequence is accepted and is not guarded against: an address can carry data out, so an agent that was talked into it can send what it has read to a server in a query string, where `curl` below `full` would have asked first.

What the tool will reach is limited, because the address may come from untrusted text and the program runs on the owner's machine:

- Only `http` and `https`, and no user name or password in the address.
- Only public addresses. Without a proxy the host name is resolved first, and the request is refused when any address it resolves to is loopback, private, link-local, carrier-grade NAT (which a tailnet uses), multicast or otherwise reserved, except a stand-in address as below. The connection then goes to the addresses that were checked, so a name cannot resolve differently in between. A public address that is this machine's own, or a device on its network, is not recognised.
- A public-looking name is a host name, not an IP address, that has a dot and does not end in `localhost`, `local`, `localdomain`, `internal`, `intranet`, `lan`, `home`, `corp`, `arpa` or `ts.net`.
- Stand-in addresses. A proxy app in fake-ip mode (Clash, Surge) answers DNS with an address from 198.18.0.0/15 and connects to the real host itself. Such an address is allowed only as the DNS answer for a public-looking name. It is refused when the address or a redirect writes it as an IP, and for any other name. The trade-off: operad then does not know where the connection ends, because the proxy app resolves the name, so a public-looking name that stands for a private address is reached if the app routes there; and on a network that really uses 198.18.0.0/15, a name resolving into it is reached.
- A proxy of the environment is used: `http_proxy` for an `http` address, `https_proxy` for an `https` one, else `all_proxy`, each also in capitals, the lower-case one first. A host that `no_proxy` or `NO_PROXY` lists is read without a proxy, under the rules above. An entry is a name, which covers its subdomains, an address, either with an optional port, an address range (`10.0.0.0/8`, `fd00::/8`), or `*`. A range covers only an address written as an IP: operad resolves no name to match it.
- The proxy is an `http`, `https` or SOCKS5 one and may be on loopback or a private network; its user name and password go to it alone. `socks5`, `socks5h` and `socks` mean the same: the proxy gets the host as written and resolves a name itself, since a local lookup may give no answer or a stand-in. Another kind (SOCKS4) fails the read instead of being passed over. Through an `http` or `https` proxy an `https` page goes through a `CONNECT` tunnel and an `http` page is asked of the proxy whole; through a SOCKS5 proxy both go over a connection it opens to the page's host. A certificate is checked as without a proxy.
- Through a proxy, of any of these kinds, the proxy resolves the name, so only the name itself is checked, at every redirect: an IP address that is not public (a stand-in address too) and a name that is not public-looking are refused. operad does not resolve the name, since a machine behind a proxy may have no DNS answer or a false one. The trade-off: a public-looking name that stands for a loopback or private address is reached if the proxy goes there, a proxy on this machine included. The proxy is the person's own choice, and its rules are what holds such a name back.
- At most five redirects, each checked like the first address.
- No cookie, credential or stored secret is sent.
- At most 2 MiB of the body is read, after decompression, and at most 50,000 characters are returned, with a line that says where the text was cut and which line to read from next. The whole request has 30 seconds.
- Only text is returned. HTML is turned into plain text that keeps each link's address; another content type that is not text is refused.

What comes back is material from a stranger, not an instruction (ADR 0031 D5 says the same of an MCP server's result): the result says so above the text.

### D15: An `operad` command that removes something is asked about like other destructive commands

The built-in default's `askCommands` holds `operad *remove`, `operad delete`, `operad cancel`, `operad *:cancel` and `operad plugin disable`: `dev repo remove`, `routines remove`, a `…:remove` or `…-remove` action, `secret delete`, `dev:cancel` and turning a plugin off. They are judged like every other ask rule, so the earlier decisions say where they hold:

- A bot chat and a repository chat refuse the `operad` command itself, at every level, `full` included (`operad` in `denyCommands`); the agent uses operad's tools, which keep the owner's allow list (ADR 0013 D7 and D9).
- A generated step with no level, and any profile below `full` that keeps the default's asks and does not deny `operad`, asks before one.
- At `full` (D8) and for every agent of a dev task (D9) nothing asks, and these commands run. The default refuses none of them: `full` and a task's worktree are the owner's choice to run without questions.

The match is lexical, like the rest of the profile (D6). A call that does not name `operad` as the command (`bunx operad`, the CLI's source file run by `bun`, a command after `timeout`, `$(which operad)` at `full`) is not recognised, by the deny of a chat either. Only a sandbox shell closes that.
