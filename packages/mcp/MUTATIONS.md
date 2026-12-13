# Mutation records — `mcp`

Rows whose mutation broke code in `packages/mcp/`, in the order they were
recorded. The root [MUTATIONS.md](../../MUTATIONS.md) explains the format and
the row fields.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0026-M22 | packages/mcp/src/server.ts | `tools/list` served the table without its last tool | `initializes, lists the table and reads every tool on fixture objects` |
| T-0026-M23 | packages/mcp/src/server.ts | a view refusal dropped `isError: true` | `initializes, lists the table and reads every tool on fixture objects` |
| T-0026-M24 | packages/mcp/src/arguments.ts | skipped the required-field check before reading a view | `initializes, lists the table and reads every tool on fixture objects` |
| T-0026-M25 | packages/mcp/src/server.ts | sent the server's log lines to stdout instead of stderr | `writes only JSON-RPC to stdout when a view logs a failure` |
| T-0026-M26 | packages/mcp/src/format.ts | made the section text block differ from its Markdown | `initializes, lists the table and reads every tool on fixture objects` |
| T-0027-M1 | packages/mcp/src/policy.ts | `actionMayRun` returned true for every action, ignoring `mcp.actions` | `splits show actions into the lead's and the owner's` |
| T-0027-M2 | packages/mcp/src/policy.ts | `actionMayRun` ignored `mcp.confirmActions`, so a confirm action ran once listed | `splits show actions into the lead's and the owner's` |
| T-0027-M3 | packages/mcp/src/policy.ts | `splitActions` kept every available action and named no owner action | `splits show actions into the lead's and the owner's` |
| T-0027-M4 | packages/mcp/src/tools.ts | `command` replaced its `input` with an empty string instead of passing it to the verb | `command runs plugin verbs with input and refuses a kernel verb` |
| T-0027-M7 | packages/mcp/src/tools.ts | `act` recorded the actor as cli/lead instead of mcp/lead | `act runs a lead rework with the mcp lead actor and refuses merge by default` |
| T-0027-M8 | packages/mcp/src/tools.ts | `command` still refused a verb whose name is a kernel verb after the named plugin declared it | `command runs a plugin verb whose name is also a kernel verb` |
| T-0027-M9 | packages/mcp/src/policy.ts | `splitPendingActions` kept every pending action and filtered none | `pending lists only the actions the lead may run` |
| T-0027-M10 | packages/mcp/src/tools.ts | `command` checked only the verb for a kernel name and let a plugin namespace that is a kernel verb run | `command refuses a plugin whose name is also a kernel verb` |
| T-0028-M1 | packages/mcp/src/server.ts | `initialize` never declared the channel capability, even with the flag | `reports a phase change with its meta and stays silent for the rest` |
| T-0028-M2 | packages/mcp/src/channel.ts | the starting rows were not kept, so objects present at start became `new` transitions | `reports a phase change with its meta and stays silent for the rest` |
| T-0028-M3 | packages/mcp/src/channel.ts | `sameRow` compared only `state`, so a change to the waiting flag was dropped | `reports a phase change with its meta and stays silent for the rest` (timed out) |
| T-0028-M4 | packages/mcp/src/channel.ts | `--types` did not filter the change listener | `--types limits the channel to the named object types` |
| T-0028-M5 | packages/mcp/src/channel.ts | the notification content left out the row's note | `reports a phase change with its meta and stays silent for the rest` |
| T-0028-M6 | packages/mcp/src/channel.ts | the waiting meta value was always `"false"` | `reports a phase change with its meta and stays silent for the rest` |
| T-0028-M7 | packages/mcp/src/channel.ts | the run log subscription did not enqueue the changed object, so a wait or running flip alone was never seen | `a run log change with no object write reports the wait and the running flag`, `reports a phase change with its meta and stays silent for the rest`, `a flipped running flag is reported without an object write` |
| T-0028-M8 | packages/mcp/src/channel.ts | hold was ignored, so notifications were sent before `notifications/initialized` (also T-0028-M12) | `nothing is written before notifications/initialized arrives` |
| T-0028-M9 | packages/mcp/src/channel.ts | a type whose seed failed reported each existing object as `new` | `a seed that fails makes the first sighting of each object a baseline` |
| T-0028-M10 | packages/mcp/src/channel.ts | an unknown `--types` entry was accepted | `a type with no views is refused with its name`, `--types names an unknown type, and a missing value, as a usage error` |
| T-0028-M11 | packages/mcp/src/channel.ts | a not-found object stayed in `last`, so a new object with its id was not new | `an object that is not found is forgotten, so it comes back as new` |
| T-0057-M1 | packages/mcp/src/channel.ts | a waiting flag turning on alone was not sent (state change only) (also T-0057-M4) | `a running flag flip alone sends nothing, and a wait turning on sends with the step`, `a wait turning on again with the state and flags of the last block sent sends nothing` |
| T-0057-M2 | packages/mcp/src/channel.ts | the row equal to the last block sent was sent again | `a wait turning on again with the state and flags of the last block sent sends nothing` |
| T-0057-M3 | packages/mcp/src/channel.ts | the `step` meta was never added | `a running flag flip alone sends nothing, and a wait turning on sends with the step` |
| T-0057-M5 | packages/mcp/src/channel.ts | the sent rows were not loaded at start, so a restart forgot the last block | `a restarted channel does not send the row the last block reported again` |
| T-0057-M6 | packages/mcp/src/channel.ts | the step came from the first active run of the object, not the one with the latest fact | `the step is the one of the run with the latest fact when two flows are active on one object` |
| T-0057-M7 | packages/mcp/src/channel.ts | runs with equal times were ordered by iteration order, not by start, last seq and run id | `the step of two active runs with equal times is chosen the same way every time` |
| T-0069-M1 | packages/mcp/src/format.ts | `show` left the mark out of its Markdown | `operad mcp > initializes, lists the table and reads every tool on fixture objects` |
| T-0069-M2 | packages/mcp/src/format.ts | `list` table left the mark and badge columns out | `operad mcp > initializes, lists the table and reads every tool on fixture objects` |

## T-0068 — the running tool returns object and title

| id | file | mutation | failing test |
|---|---|---|---|
| T-0068-M1 | packages/mcp/src/tools.ts | the running tool did not pass the views, so no title was found | `operad mcp > initializes, lists the table and reads every tool on fixture objects` |

## T-0064 — the channel sends waits, ends and loops

| id | file | mutation | failing test |
|---|---|---|---|
| T-0064-M1 | packages/mcp/src/channel.ts | an end was never recognised from the row's final flag | `the channel's sources > what the default sends > a start and a check starting send nothing; a wait opening and an end send with their reason`, `the channel's sources > what the default sends > a plan-like object reaching its final state sends with reason ended` |
| T-0064-M2 | packages/mcp/src/channel.ts | the loop block was sent again on each later arrival | `the channel's sources > what the default sends > three returns to one state without a wait send one loop block, not three` |
| T-0064-M3 | packages/mcp/src/channel.ts | a wait did not start the loop count again | `the channel's sources > what the default sends > a wait between the returns starts the count again` |
| T-0064-M4 | packages/mcp/src/channel.ts | the default notify list was `changes` instead of waiting, ended and loop | `the channel's sources > what the default sends > a start and a check starting send nothing; a wait opening and an end send with their reason` |
| T-0064-M5 | packages/mcp/src/channel.ts | an unknown notify entry was accepted | `the channel's sources > what the default sends > an unknown notify entry is refused with its name` |
| T-0064-M6 | packages/mcp/src/channel.ts | the looped flag was not saved with the sent row, so a restart sent the loop block again | `a restarted channel does not send a loop block again for the same stretch` |
| T-0064-M7 | packages/mcp/src/channel.ts | the pending item's prompt was never used as the wait's reason | `a wait carries the reason of its pending item when the row has no note` |
| T-0052-M12 | packages/mcp/src/tools.ts | the `list` tool did not pass `parent` on | `operad mcp hierarchy > list takes root and parent, with or without a type` |

## T-0158 — a wait the plugin answers itself is not announced

| id | file | mutation | failing test |
|---|---|---|---|
| T-0158-M1 | packages/mcp/src/channel.ts | a pending item marked `auto` was announced as a wait like any other | `a wait the plugin answers itself > is not announced, and its end is`, `the pending view and the plugin's automatic answer > an auto wait sends no block and its merge sends ended; a refused answer is announced` |
| T-0158-M2 | packages/mcp/src/channel.ts | a skipped wait was not looked at again on a later change, so a withdrawn answer was never announced | `a wait the plugin answers itself > is announced when the automatic answer is withdrawn` |

## T-0177

| id | file | mutation | failing test |
|---|---|---|---|
| T-0177-M4 | packages/mcp/src/channel.ts | the `announce: false` check removed, so a person's proposed task was announced | `a proposed task > is pending and drawn waiting; one block for what the plugin opened, none for a person's` |
| T-0175-M3 | packages/mcp/src/server.ts | the instructions kept saying owner decisions are not offered when the owner allowed actions | `operad mcp > instructions follow the configured allow lists` |
| T-0227-M2 | packages/mcp/src/server.ts | the registry got no run control, so `dev:cancel` left the task's run waiting | `cancelling a task through MCP ends the run that waits on it` |

## T-0210 — follow-ups from the flow-stops reviews

| id | file | mutation | failing test |
|---|---|---|---|
| T-0210-M9 | packages/mcp/src/server.ts | the instructions named an action that asks for confirmation and is not in `confirmActions` | `operad mcp > instructions do not promise an action that asks for confirmation and is not confirmed` |
| T-0210-M14 | packages/mcp/src/channel.ts | a block sent for a waiting object for another reason did not read the wait's pending prompt | `the channel's sources > what the default sends > a block for a state change of a waiting object still carries the wait's prompt` |
| T-0188-M16 | packages/mcp/src/server.ts | an unknown tool threw instead of giving an error result | `the tools opened in a harness's own process > an unknown tool and a bad argument are error results, not throws` |
| T-0239-M6 | packages/mcp/src/format.ts | the running list did not show the queued time | `the running list > a step queued for a check place shows queued, and its queued time once it runs` |
| T-0318-M2 | packages/mcp/src/format.ts | the list table's wait column dropped (the wait only in `show`) | `mcp format > writes one row per object with its scope, flags and escaped cells` |
| T-0339-M21 | packages/mcp/src/tools.ts | `act` passed a file argument through instead of saying why not | `operad mcp > act says why a file argument cannot be passed, and still runs the action without one` |

## T-0361 — a live section reads what follows a mark, with a tail

| id | file | mutation | failing test |
|---|---|---|---|
| T-0361-M8 | packages/mcp/src/tools.ts | the `section` tool dropped its `after` argument instead of passing it on | `operad mcp > initializes, lists the table and reads every tool on fixture objects` |
| T-0389-M1 | packages/mcp/src/policy.ts | `mcpPolicy(undefined)` fell back to a list naming `chat:close` instead of allowing nothing | `with no mcp config the policy allows no action; the configured lists decide` |

## T-0443 — the parameters a list request may carry

| id | file | mutation | failing test |
|---|---|---|---|
| T-0443-M1 | packages/mcp/src/server.ts | an otherwise valid params object was refused again when it carried keys | `operad mcp > accepts the parameters the MCP specification allows on ping and tools/list` |

## T-0523 — the pending Markdown says what each choice is

| id | file | mutation | failing test |
|---|---|---|---|
| T-0523-M1 | packages/mcp/src/format.ts | the pending Markdown dropped each choice's label, hint, role and note | `the pending Markdown > writes one section per item, with its choices, actions, object and link` |

## T-0587 — the search and read tools

| id | file | mutation | failing test |
|---|---|---|---|
| T-0587-M6 | packages/mcp/src/tools.ts | the `search` tool called the memory plugin's `read` verb instead of `search`, so every search became a read without an id | `the search tool a bot gets > searches the wiki and the bot's memory and names the document and line range` |

## T-0598 — read and search mark untrusted notes

| id | file | mutation | failing test |
|---|---|---|---|
| T-0598-M1 | packages/mcp/src/format.ts | the read Markdown emitted a `Backlinks` heading even when the document had no backlinks | `the read Markdown > leaves the section out when nothing links to the document` |
| T-0598-M2 | packages/mcp/src/format.ts | the read Markdown dropped the untrusted mark from a linking note | `the read Markdown > ends with the notes that link to the document, with a line and excerpt` |
| T-0598-M3 | packages/mcp/src/format.ts | the search Markdown dropped the untrusted mark from a result | `the search Markdown > marks a result whose note is untrusted` |

## T-0635 — one elapsed format

| id | file | mutation | failing test |
|---|---|---|---|
| T-0635-M3 | packages/mcp/src/format.ts | the running table's run time subtracted a second | `the running Markdown > writes one row per run and formats each duration` |

## T-0813 — the guide of a plugin config.json does not name

| id | file | mutation | failing test |
|---|---|---|---|
| T-0813-M2 | packages/mcp/src/server.ts | tools opened without a list did not take the shared one | `the tools opened in an agent's process answer it once the home was opened` |
| T-0813-M4 | packages/mcp/src/stdio.ts | the stdio program ignored `--optional` | `the tools server a harness starts answers it` |
## T-0814 — a question carries a command for the person to run

| id | file | mutation | failing test |
|---|---|---|---|
| T-0814-M8 | packages/mcp/src/format.ts | the pending Markdown left the command out of its code block | `the pending Markdown > puts a question's command alone in a code block` |

## T-0820 — the login question says its command once

| id | file | mutation | failing test |
|---|---|---|---|
| T-0820-M9 | packages/mcp/src/format.ts | the pending Markdown left the command out | `the pending Markdown > puts a question's command alone in a code block` |

## T-0816 — terminal on in a new home

| id | file | mutation | failing test |
|---|---|---|---|
| T-0816-M44 | packages/mcp/src/stdio.ts | the stdio program ignored `--stand-ins` | `Setup Dev where config.json does not name dev > the tools server a harness starts loads the stand-in of a package that is not installed` |

## T-0831 — review findings of the offered shipped plugins

| id | file | mutation | failing test |
|---|---|---|---|
| T-0831-M3 | packages/mcp/src/server.ts | the optional list stayed in this process | `the lists the server is given reach the processes started from it` |

## T-0872: proposals and the login item in the chat that caused them

| id | file | mutation | failing test |
|---|---|---|---|
| T-0872-M2 | packages/mcp/src/tools.ts | the `command` tool did not pass the caller on | `the chat the tools serve > reaches the command the `command` tool runs` |

## T-0875: the `read` tool reads a public web page

All fail in `packages/mcp/test/web-read.test.ts`.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0875-M1 | packages/mcp/src/tools.ts | an address went to the memory plugin like a document id | `the read tool > reads a web page without the memory plugin and says it is material` |
| T-0875-M2 | packages/mcp/src/web.ts | any scheme was accepted | `what a web read refuses to reach > other schemes and addresses with a password` |
| T-0875-M3 | packages/mcp/src/web.ts | the resolved addresses were not checked | `what a web read refuses to reach > loopback and private targets, however they are written, before any request` |
| T-0875-M4 | packages/mcp/src/web.ts | only the first address was checked, not a redirect's | `what a web read refuses to reach > a redirect to a loopback address, a private name or a file` |
| T-0875-M5 | packages/mcp/src/web.ts | the connection was not pinned to the checked addresses | `reading a web page > returns the page as text, with its title and the addresses of its links` |
| T-0875-M6 | packages/mcp/src/web.ts | more redirects were followed than the cap | `reading a web page > follows a few redirects, without cookies, and no more` |
| T-0875-M7 | packages/mcp/src/web.ts | the body cap was raised | `reading a web page > reads no more of a body than the cap, also after decompression` |
| T-0875-M8 | packages/mcp/src/web.ts | the returned text had no cap | `reading a web page > cuts the text at the size cap and goes on from a later line` |
| T-0875-M9 | packages/mcp/src/web.ts | any content type was read | `reading a web page > refuses what is not text and an answer that is not a success` |
| T-0875-M10 | packages/mcp/src/web.ts | HTML was returned as it came | `reading a web page > returns the page as text, with its title and the addresses of its links` |
| T-0875-M11 | packages/mcp/src/web.ts | a stop did not end the read | `reading a web page > ends a read that is stopped` |
| T-0875-M12 | packages/mcp/src/web.ts | an address with a user name or password was accepted | `what a web read refuses to reach > other schemes and addresses with a password` |
| T-0875-M13 | packages/mcp/src/web.ts | a long line was not split | `reading a web page > cuts one very long line too` |
| T-0875-M14 | packages/mcp/src/web.ts | every page was decoded as UTF-8 | `reading a web page > unpacks a compressed body and reads the page's own character set` |
| T-0875-M15 | packages/mcp/src/web.ts | a compressed body was not unpacked | `reading a web page > unpacks a compressed body and reads the page's own character set` |
| T-0875-M16 | packages/mcp/src/web.ts | the text did not say it is material | `the read tool > reads a web page without the memory plugin and says it is material` |
| T-0875-M17 | packages/mcp/src/web.ts | a read had no time limit | `reading a web page > ends a read when its time limit of 30 seconds passes` |
| T-0875-M18 | packages/mcp/src/web.ts | the title was not cut | `reading a web page > cuts a long title, which counts toward the size cap` |

## T-0885: a login's questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0885-M4 | packages/mcp/src/channel.ts | an item that only covers the object was taken before its own | `the channel's sources > what the default sends > a wait carries its own item's reason, not that of an item that only covers it` |
## T-0888: the web read behind a proxy and with fake-ip DNS

All fail in `packages/mcp/test/web-proxy.test.ts`. M6 also stands for a redirect through the proxy (`checks every redirect through the proxy` fails too).

| id | file | mutation | failing test |
|---|---|---|---|
| T-0888-M1 | packages/mcp/src/web.ts | the environment's proxy was not used | `a web read through the environment's proxy > asks the proxy for an http page, without resolving its name` |
| T-0888-M2 | packages/mcp/src/web-proxy.ts | an https address took the http proxy | `a web read through the environment's proxy > uses the proxy of the address's own scheme, the lower-case name first` |
| T-0888-M3 | packages/mcp/src/web-proxy.ts | `NO_PROXY` was ignored | `NO_PROXY > reads a listed host directly, under the rules of a direct read` |
| T-0888-M4 | packages/mcp/src/web-proxy.ts | a `NO_PROXY` name did not cover its subdomains | `NO_PROXY > which hosts it lists` |
| T-0888-M5 | packages/mcp/src/web-proxy.ts | the port of a `NO_PROXY` entry was ignored | `NO_PROXY > which hosts it lists` |
| T-0888-M6 | packages/mcp/src/web.ts | a proxied host was not checked | `a web read through the environment's proxy > refuses a local or private target as it is written, before asking the proxy` |
| T-0888-M7 | packages/mcp/src/web.ts | a proxied host name such as `localhost` was accepted | `a web read through the environment's proxy > refuses a local or private target as it is written, before asking the proxy` |
| T-0888-M8 | packages/mcp/src/web.ts | a stand-in address written as an IP was accepted | `fake-ip DNS > refuses a stand-in address written as an IP` |
| T-0888-M9 | packages/mcp/src/web.ts | a stand-in answer from DNS was refused | `fake-ip DNS > reads a public name that resolves to a stand-in address` |
| T-0888-M10 | packages/mcp/src/web.ts | any name could resolve to a stand-in | `fake-ip DNS > refuses a stand-in for a name that does not look public` |
| T-0888-M11 | packages/mcp/src/web-proxy.ts | a SOCKS proxy was passed over and the page read directly | `a web read through the environment's proxy > refuses a proxy it cannot use instead of passing it over` |
| T-0888-M12 | packages/mcp/src/web-proxy.ts | the proxy's user name and password were not sent | `a web read through the environment's proxy > gives the proxy its user name and password, and nobody else` |
| T-0888-M13 | packages/mcp/src/web-proxy.ts | the proxy's password went to the page's server through the tunnel | `a web read through the environment's proxy > gives the proxy its user name and password, and nobody else` |
| T-0888-M14 | packages/mcp/src/web.ts | the connection through a proxy was not closed | `a web read through the environment's proxy > closes its connections when the page is read` |
| T-0888-M15 | packages/mcp/src/web-proxy.ts | the certificate of a tunnelled page was not checked | `a web read through the environment's proxy > checks the certificate of a tunnelled page` |
| T-0888-M16 | packages/mcp/src/web-proxy.ts | a proxy's 407 was reported as the page's answer | `a web read through the environment's proxy > says when the proxy refuses or cannot be reached` |
| T-0888-M17 | packages/mcp/src/web-proxy.ts | a stop during the tunnel's TLS handshake was ignored | `a web read through the environment's proxy > ends a read that is stopped while the tunnel's TLS says nothing` |
| T-0888-M18 | packages/mcp/src/web-proxy.ts | an https proxy was spoken to without TLS | `a web read through the environment's proxy > reaches a proxy that speaks TLS` |
| T-0888-M19 | packages/mcp/src/web-proxy.ts | the certificate of an https proxy was not checked | `a web read through the environment's proxy > checks the certificate of a proxy that speaks TLS` |
| T-0888-M20 | packages/mcp/src/web-proxy.ts | the tunnelled request said `connection: close`, as Bun does by itself | `a web read through the environment's proxy > closes its connections when the page is read` |

## T-0893: the web read through a SOCKS5 proxy, and `NO_PROXY` ranges

All fail in `packages/mcp/test/web-proxy.test.ts`.

| id | file | mutation | failing test |
|---|---|---|---|
| T-0893-M1 | packages/mcp/src/web-proxy.ts | a SOCKS proxy was refused | `a web read through a SOCKS5 proxy > gives the proxy the host's name and reads the page over its connection` |
| T-0893-M2 | packages/mcp/src/web-proxy.ts | only `socks5` was taken, not `socks5h` or `socks` | `a web read through a SOCKS5 proxy > gives the proxy the host's name and reads the page over its connection` |
| T-0893-M3 | packages/mcp/src/web-proxy.ts | a SOCKS proxy without a port was reached on port 80 | `a web read through a SOCKS5 proxy > is on port 1080 unless its address names another` |
| T-0893-M4 | packages/mcp/src/web-socks.ts | an IPv6 address was sent as a name | `a web read through a SOCKS5 proxy > sends an IP address as one` |
| T-0893-M5 | packages/mcp/src/web-socks.ts | the groups after `::` of an IPv6 address were put in the wrong place | `a web read through a SOCKS5 proxy > sends an IP address as one` |
| T-0893-M6 | packages/mcp/src/web-socks.ts | the password sign-in was not offered | `a web read through a SOCKS5 proxy > gives the proxy its user name and password, and nobody else` |
| T-0893-M7 | packages/mcp/src/web-proxy.ts | the password was sent still percent-encoded | `a web read through a SOCKS5 proxy > gives the proxy its user name and password, and nobody else` |
| T-0893-M8 | packages/mcp/src/web-socks.ts | a refused password was passed over | `a web read through a SOCKS5 proxy > says when the proxy refuses or cannot be reached, without the password` |
| T-0893-M9 | packages/mcp/src/web-socks.ts | a failed request was taken for an open connection | `a web read through a SOCKS5 proxy > says when the proxy refuses or cannot be reached, without the password` |
| T-0893-M10 | packages/mcp/src/web-socks.ts | the connection was used before the whole answer had arrived | `a web read through a SOCKS5 proxy > takes an answer in pieces, with any kind of address` |
| T-0893-M11 | packages/mcp/src/web-socks.ts | the answer's version was not checked | `a web read through a SOCKS5 proxy > says when what answers is no SOCKS5 proxy` |
| T-0893-M12 | packages/mcp/src/web-socks.ts | a stop during the SOCKS5 exchange was ignored | `a web read through a SOCKS5 proxy > ends a read that is stopped at any stage` |
| T-0893-M13 | packages/mcp/src/web-proxy.ts | the connection through a proxy was not closed | `a web read through the environment's proxy > closes its connections when the page is read` |
| T-0893-M14 | packages/mcp/src/web-proxy.ts | an https page over a connection was asked for without TLS | `a web read through a SOCKS5 proxy > gives the proxy the host's name and reads the page over its connection` |
| T-0893-M15 | packages/mcp/src/web.ts | a host read through a SOCKS5 proxy was not checked | `a web read through a SOCKS5 proxy > refuses a local or private target as it is written, before asking the proxy` |
| T-0893-M16 | packages/mcp/src/web-socks.ts | a user name or password too long to send was accepted | `a web read through a SOCKS5 proxy > says when the proxy refuses or cannot be reached, without the password` |
| T-0893-M17 | packages/mcp/src/web-socks.ts | the opened connection was left paused, which Bun's HTTP client never reads | `a web read through a SOCKS5 proxy > gives the proxy the host's name and reads the page over its connection` |
| T-0893-M18 | packages/mcp/src/web-proxy.ts | a `NO_PROXY` range was ignored | `NO_PROXY > which hosts it lists` |
| T-0893-M19 | packages/mcp/src/web-proxy.ts | a `NO_PROXY` prefix longer than the address was not refused | `NO_PROXY > which hosts it lists` |
| T-0893-M20 | packages/mcp/src/web-proxy.ts | a SOCKS proxy address without a host was accepted | `a web read through the environment's proxy > refuses a proxy it cannot use instead of passing it over` |
| T-0893-M21 | packages/mcp/src/web-socks.ts | a host name too long to send was accepted | `a web read through a SOCKS5 proxy > refuses a host name too long to send, also from a redirect` |
| T-0893-M22 | packages/mcp/src/web-socks.ts | an answer with an unknown kind of address was taken for an IPv4 one | `a web read through a SOCKS5 proxy > refuses a success answer with an unknown kind of address or with more after it` |
| T-0893-M23 | packages/mcp/src/web-socks.ts | bytes after the proxy's answer were accepted | `a web read through a SOCKS5 proxy > refuses a success answer with an unknown kind of address or with more after it` |
| T-0898-M16 | packages/mcp/src/tools.ts | an unknown verb's refusal did not list the plugin's verbs | `the command tool and a verb it does not know > is refused with the plugin's verbs, each with its usage` |
| T-0898-M17 | packages/mcp/src/tools.ts | `help` was refused like any unknown verb | `the command tool and a verb it does not know > help, --help and -h answer the verbs without an error` |
| T-0898-M18 | packages/mcp/src/tools.ts | `--help` as a declared verb's argument ran the command | `the command tool and a verb it does not know > --help as a declared verb's only argument answers its usage and runs nothing` |

| T-0895-M1 | packages/mcp/src/tools.ts | the `command` tool did not ask whether a command is open to agents | `the command tool of a chat's agent > refuses to remove a repository, and the person's command line still removes it` (`packages/cli/test/heavy/agent-command.test.ts`) |
## T-0899

| id | file | mutation | failing test |
|---|---|---|---|
| T-0899-M1 | packages/mcp/src/tools.ts | the read tool did not take a docs address | `the read tool and operad's docs > reads a user page and a plugin page, with no memory plugin loaded` |
| T-0899-M2 | packages/mcp/src/docs.ts | a docs address was not checked against the list of pages | `the read tool and operad's docs > the rest of the install is not readable` |
| T-0899-M3 | packages/mcp/src/docs.ts | a heading's section ran to the end of the page | `the read tool and operad's docs > a heading gives its section alone, however the heading is capitalised` |
| T-0899-M4 | packages/mcp/src/docs.ts | a long page was not cut | `the read tool and operad's docs > a long page is cut at the limit and read on from the line it names` |
| T-0899-M5 | packages/mcp/src/docs.ts | an install read the checkout's docs directory | `the read tool and operad's docs > an install reads the pages inside the package, a checkout its own docs` |
| T-0899-M6 | packages/mcp/src/tools.ts | an unknown verb's error did not list the verbs and the page | `a verb the command tool does not know > is refused with the plugin's verbs and its page` |
| T-0899-M7 | packages/mcp/src/tools.ts | the verb `help` was refused like any unknown verb | `a verb the command tool does not know > help answers with the same and is no error` |
| T-0899-M9 | packages/mcp/package.json | packing did not copy the docs into the package | `publishing and installing the packages > an installed operad has the docs, and a chat's tools read them and no other file of the install` |
| T-0899-M10 | packages/mcp/src/docs-pack.ts | packing kept a copied page the repository no longer has | `the read tool and operad's docs > packing again removes a page the repository no longer has` |
| T-0899-M11 | packages/mcp/src/tools.ts | the verb list did not end with the plugin's docs page | `a verb the command tool does not know > is refused with the plugin's verbs and its page` |

## T-0909 — an agent answers no question of a person

| id | file | mutation | failing test |
|---|---|---|---|
| T-0909-M1 | packages/mcp/src/tools.ts | the old code: `answer` recorded a choice for any question that stands for no action | `a question meant for the person > is not answered by the tools of a lead while its step waits` (and of `job:other`, `chat:C-0001`), `a question meant for the person > is not answered by the tools after it moved to a flow wait` |
| T-0909-M2 | packages/mcp/src/tools.ts | `answer` ran a question's action without `actionMayRun` | `a question whose choices are the object's actions > runs only an action the owner keeps` |
| T-0909-M3 | packages/mcp/src/tools.ts | `command` ran a call without asking `mcp.actions` for a grant | `the command tool > keeps a repository the owner did not let it remove` |
| T-0909-M4 | packages/mcp/src/tools.ts | `command` left `confirmActions` out for a verb named like a confirm action | `the command tool > asks the grant for a verb that says nothing, and both lists when the name is an action that confirms` |

## T-0909 — which calls need no grant

| id | file | mutation | failing test |
|---|---|---|---|
| T-0909-M13 | packages/mcp/src/tools.ts | the `command` tool did not tell the declaration who calls | `the command tool > lets a lead set or cancel no follow-up the owner did not list, and passes the chat's own agent through` (`packages/mcp/test/command-grant.test.ts`) |

## T-0927 — review findings of the serve CPU work

| id | file | mutation | failing test |
|---|---|---|---|
| T-0927-M9 | packages/mcp/src/channel.ts | the channel read an active run's whole history on every change | `the channel's sources > a later change reads only the run facts newer than the step it last saw` (`packages/mcp/test/channel.test.ts`) |

## T-0925 — follow-ups of the guide questions in the chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0925-M1 | packages/mcp/src/server.ts | the in-process tools did not read config.json again | `the tools read config.json again when it changes` (`packages/mcp/test/command-help.test.ts`) |
| T-0925-M2 | packages/mcp/src/server.ts | the stdio server did not read config.json again | `the stdio server reads config.json again when it changes` (`packages/mcp/test/command-help.test.ts`) |

## T-0949 — a person's search reaches every chat

| id | file | mutation | failing test |
|---|---|---|---|
| T-0949-M1 | packages/mcp/src/tools.ts | the memory search and read tools did not pass the caller, so a bot's search reached every bot's chats | `the search tool a bot gets > the search tool keeps a chat's agent to its own chats` |

## T-0952 — first-run assistant follow-ups

| id | file | mutation | failing test |
|---|---|---|---|
| T-0952-M1 | packages/mcp/src/html-text.ts | every link address was added whatever the page's total | `bounds the link addresses it adds, so a page full of links cannot grow without a cap` |
| T-0952-M2 | packages/mcp/src/html-text.ts | a list item's first paragraph started on a new line, leaving a lone "-" | `keeps a list item's text on its own line when it is wrapped in a paragraph or a div` |
| T-0952-M3 | packages/mcp/src/web.ts | the default clock was a signal that never aborted | `uses the 30 second clock when no clock is given` |
| T-0952-M4 | packages/mcp/src/web-socks.ts | a password reply's version byte was not checked | `refuses a password answer that is not version 1` |
| T-0952-M5 | packages/mcp/src/server.ts | a call's stop signal was not put on its web read | `a stop ends a web read in progress` |
| T-0952-M6 | packages/mcp/src/docs.ts | a bare sibling link on a plugin page was looked up only among user pages | `a sibling link on a plugin page names the plugin page, and a repeated heading gets -1` |
| T-0952-M7 | packages/mcp/src/docs.ts | repeated headings got no GitHub-style -1 suffix | `a sibling link on a plugin page names the plugin page, and a repeated heading gets -1` |
| T-0952-M8 | packages/mcp/src/docs-pack.ts | a copied page was staged inside the packed docs folder | `packing again removes a page the repository no longer has` |
| T-0952-M9 | packages/mcp/src/tools.ts | a refused command's input was left out of the line the person reads | `a refused command carries its input, so the person can run it` |
| T-0952-M10 | packages/mcp/src/tools.ts | an action's name also granted a closed subcommand of a command with that name | `allowing an action's name does not grant a closed use of a command with the same name` |
| T-0952-M11 | packages/mcp/src/tools.ts | a kernel verb as an unknown verb answered without the plugin's verbs | `that is a kernel's name is refused with the same list` |

## T-0964 — a repo filter for the Claude Code channel

| id | file | mutation | failing test |
|---|---|---|---|
| T-0964-M1 | packages/mcp/src/channel.ts | the channel sent a block for an object of a repo the list left out | `the channel's sources > a repo list sends a waiting object of a listed repo and leaves out another's` (`packages/mcp/test/channel.test.ts`) |
| T-0964-M2 | packages/mcp/src/channel.ts | an object with no repo was dropped when a repo list was set | `the channel's sources > an object with no repo is sent while a repo list is set` (`packages/mcp/test/channel.test.ts`) |
| T-0964-M3 | packages/mcp/src/channel.ts | no repo list was read as an empty list, so every object with a repo was dropped | `the channel's sources > without a repo list blocks are sent for objects of every repo` (`packages/mcp/test/channel.test.ts`) |
| T-0964-M4 | packages/mcp/src/server.ts | `--repos` did not override `mcp.channel.repos` | `operad mcp --claude-channel > --repos overrides the config's repo list` (`packages/mcp/test/heavy/server.test.ts`) |
| T-0964-M5 | packages/mcp/src/channel.ts | an unknown repo name was accepted at start | `the channel's sources > an unknown repo is refused with its name` (`packages/mcp/test/channel.test.ts`), `operad mcp --claude-channel > --repos names an unknown repo, and a missing value, as a usage error` (`packages/mcp/test/heavy/server.test.ts`) |
| T-0964-M6 | packages/mcp/src/server.ts | the config's repo list was not given to the channel without a flag | `operad mcp --claude-channel > the config's repo list filters without a flag` (`packages/mcp/test/heavy/server.test.ts`) |
| T-0964-M7 | packages/cli/src/main.ts | `--repos=` was not read as the flag's value | `operad mcp --claude-channel > --repos= and repeated flags are read together`, `operad mcp --claude-channel > --repos names an unknown repo, and a missing value, as a usage error` (`packages/mcp/test/heavy/server.test.ts`) |
| T-0964-M8 | packages/cli/src/main.ts | a repeated `--repos` flag replaced the earlier names instead of adding to them | `operad mcp --claude-channel > --repos= and repeated flags are read together` (`packages/mcp/test/heavy/server.test.ts`) |

## T-0965 — follow-ups of the channel's repo filter

| id | file | mutation | failing test |
|---|---|---|---|
| T-0965-M1 | packages/mcp/src/channel.ts | a row's scope was treated as a repository even when it named another namespace | `the channel's sources > an object whose scope is not a registered repository is sent while a repo list is set` (`packages/mcp/test/channel.test.ts`) |
| T-0965-M2 | packages/mcp/src/channel.ts | the repo list was checked even when no loaded plugin registers repositories | `the channel's sources > a repo list starts when no loaded plugin registers repositories` (`packages/mcp/test/channel.test.ts`) |
| T-0965-M3 | packages/mcp/src/channel.ts | the repo list was checked even when a plugin could not list its repositories | `the channel's sources > a repo list starts when a plugin cannot list its repositories` (`packages/mcp/test/channel.test.ts`) |
| T-0965-M4 | packages/mcp/src/channel.ts | a config repo refusal named the `--repos` flag instead of the config key | `the channel's sources > an unknown repo is refused with its name` (`packages/mcp/test/channel.test.ts`), `operad mcp --claude-channel > an unknown repo in the config names the config key` (`packages/mcp/test/heavy/server.test.ts`) |
| T-0965-M5 | packages/mcp/src/channel.ts | a plugin that could not list its repositories had its scopes skipped by the filter, so objects of other repositories sent | `the channel's sources > a repo list starts when a plugin cannot list its repositories` (`packages/mcp/test/channel.test.ts`) |

## T-0972 — the MCP allow lists and the loaded plugins

| id | file | mutation | failing test |
|---|---|---|---|
| T-0972-M1 | packages/mcp/src/policy.ts | `namesAction` treated every entry as defined, so an entry no plugin defines raised no warning | `the MCP allow lists and the loaded plugins > start warns about an entry no plugin defines and promises only the actions that exist` (`packages/mcp/test/action-config.test.ts`) |
| T-0972-M2 | packages/mcp/src/server.ts | `instructionsFor` treated an action that is not loaded as runnable, so the instructions promised `demo:ghost` | `the MCP allow lists and the loaded plugins > start warns about an entry no plugin defines and promises only the actions that exist` (`packages/mcp/test/action-config.test.ts`) |
| T-0972-M3 | packages/mcp/src/policy.ts | the did-not-load branch was removed, so a failed plugin's entry was called unknown | `the MCP allow lists and the loaded plugins > a plugin that did not load is named instead of its actions being called unknown` (`packages/mcp/test/action-config.test.ts`) |
## T-0970 — a new reason a task waits is announced again

| id | file | mutation | failing test |
|---|---|---|---|
| T-0970-M1 | packages/mcp/src/channel.ts | a changed wait reason did not make the block a waiting one, so only the unchanged row decided | `the channel's sources > what the default sends > a wait whose reason changes sends another waiting block with the new reason` (`packages/mcp/test/channel.test.ts`) |
| T-0970-M2 | packages/mcp/src/channel.ts | a first prompt that appeared after the wait opened was not treated as a new reason, because no earlier reason existed | `the channel's sources > what the default sends > a first prompt that appears after the wait opened sends a waiting block` (`packages/mcp/test/channel.test.ts`) |
| T-0970-M3 | packages/mcp/src/channel.ts | starting waits were seeded without their current reason, so the same reason after a restart looked new | `the channel's sources > what the default sends > a wait already open at the start carries its reason, so only a new reason sends` (`packages/mcp/test/channel.test.ts`) |
| T-0970-M4 | packages/mcp/src/channel.ts | a new wait reason did not start a new loop stretch | `the channel's sources > what the default sends > a new wait reason starts a new loop stretch` (`packages/mcp/test/channel.test.ts`) |
| T-0970-M5 | packages/mcp/src/channel.ts | every change of a waiting object read the pending list again | `the channel's sources > what the default sends > a change under the same wait and step does not read the pending items again` (`packages/mcp/test/channel.test.ts`) |
| T-0970-M6 | packages/mcp/src/channel.ts | a new wait under the same step did not read its item, because only the wait flag, row state and step were compared | `the channel's sources > what the default sends > a wait whose reason changes sends another waiting block with the new reason` (`packages/mcp/test/channel.test.ts`) |

## T-0974 — a verb's help lists its subcommands

| id | file | mutation | failing test |
|---|---|---|---|
| T-0974-M2 | packages/mcp/src/tools.ts | a verb's usage was kept on one line instead of one line per subcommand | `the command tool and a verb it does not know > a verb's help lists each subcommand on its own line` |

## T-0976 — a lead answers a worker's open question

| id | file | mutation | failing test |
|---|---|---|---|
| T-0976-M2 | packages/mcp/src/tools.ts | the `mcp.answers` grant check was removed, so every open question could be answered | `an open question a worker asked > is refused without mcp.answers, and no answer is recorded` (`packages/mcp/test/answer.test.ts`) |
| T-0976-M3 | packages/mcp/src/tools.ts | the tool ignored its `text` argument, so a one-question form could not take the person's words | `an open question a worker asked > takes a text answer when mcp.answers allows the question` (`packages/mcp/test/answer.test.ts`) |
| T-0976-M6 | packages/mcp/src/tools.ts | the caller check was removed, so a chat agent's tools could answer a worker's question | `an open question a worker asked > is refused for a chat agent's tools even when mcp.answers allows it` (`packages/mcp/test/answer.test.ts`) |
| T-0976-M7 | packages/mcp/src/policy.ts | `isWorkerOpenQuestion` accepted every form, so a plan review became answerable | `an open question a worker asked > does not open a plan review, even when mcp.answers allows the question` (`packages/mcp/test/answer.test.ts`) |
## T-0978 — skipped plugins, quiet waits and answer grants

| id | file | mutation | failing test |
|---|---|---|---|
| T-0978-M1 | packages/mcp/src/policy.ts | a skipped plugin was not counted as one that did not load, so its entry was called unknown | `the MCP allow lists and the loaded plugins > a plugin the load skipped is named too, instead of its entry being called unknown` (`packages/mcp/test/action-config.test.ts`) |
| T-0978-M2 | packages/mcp/src/channel.ts | a reason change under an auto-answered wait started a new loop stretch, so loop counting was reset without a block | `the channel's sources > what the default sends > a reason change under an auto-answered wait does not start a new loop stretch` (`packages/mcp/test/channel.test.ts`) |
| T-0978-M3 | packages/mcp/src/policy.ts | an answer refusal named only the flow or `*`, not the object key that is also a grant | `an open question a worker asked > is refused without mcp.answers, and no answer is recorded` (`packages/mcp/test/answer.test.ts`) |
| T-0988-M1 | packages/mcp/src/docs.ts | `agy` had no docs page, so an agent reading about it got the index | `docs > the page named for each plugin operad ships exists` (`packages/mcp/test/docs.test.ts`) |

## T-0989 — the usage plugin's docs page

| id | file | mutation | failing test |
|---|---|---|---|
| T-0989-M22 | packages/mcp/src/docs.ts | `usage` had no page in the plugin page list, so an agent was sent to the index | `the read tool and operad's docs > the page named for each plugin operad ships exists` (`packages/mcp/test/docs.test.ts`) |
