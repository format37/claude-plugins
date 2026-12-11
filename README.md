# claude-plugins

Two small mods for [Claude Code](https://claude.com/claude-code). Each adds one row above the prompt.

```
Fable 5.1 · max · context 25% · session 15% 1h 30m · weekly 23% 3d 1h · weekly Fable 18% 3d 1h
tok/s ▕⠀⠀⠀⣤⣶⡆⠀⢠⣶⣿⣷⡆⠀⠀⠀⠀⣤⠀⠀⠀⠀⣴⣶⣿⣿⡆⠀⠀⣶⣿▏ 87 last · avg 71 · peak 112 · 48.2k tok/1h
```

## Install

At the prompt of a terminal session:

```
/plugin install context-bar --marketplace format37/claude-plugins
/plugin install token-speed --marketplace format37/claude-plugins
```

From a shell:

```
claude plugin install context-bar --marketplace format37/claude-plugins
claude plugin install token-speed --marketplace format37/claude-plugins
```

Answer `y` to add the marketplace, then pick a scope. The mods are independent: install either or both.

They are written against Claude Code 2.1.345 and need a build that loads hooks modules (mods).

## context-bar

One line with what you would otherwise look up with `/context`, `/usage`, `/model` and `/effort`:

- the main conversation's model and the effort its last request was sent with
- how full the context window is
- your usage limits (the 5-hour session, the weekly one, each model's weekly) with the time until each resets

Percentages turn yellow from 60% and red from 85%. `/context-bar` hides or shows the line, and the choice is remembered across sessions.

To read the limits, the mod asks `https://api.anthropic.com/api/oauth/usage`, the endpoint `/usage` reads, with the session's own login, at most once a minute. Where that is refused or out of reach, it falls back to the figures Claude Code already has from response headers. It sends nothing anywhere else.

## token-speed

Output tokens per second over the last hour, as a one-line chart.

- **The chart** is 30 braille characters for 60 minutes, the oldest on the left, two minutes to a character. Each minute is a bar of one to four dots, scaled to the hour's fastest minute. A blank is a minute in which nothing was generated.
- **`~87 now`** appears while a response is being written, about once a second. It is an estimate from the characters streamed so far.
- **`87 last`** replaces it when the response ends: its exact speed, the API's output token count divided by the time from the first streamed piece to the last.
- **`avg`, `peak`, `tok/1h`** are the hour's average speed, its fastest minute and its total output tokens. On a narrow terminal they drop off from the right.

Subagents' responses count with the main conversation's, so a faster or slower subagent model moves the numbers. The history belongs to the session: a new session starts with an empty chart. The mod makes no network requests.

## Developing

Each folder is a complete mod. To run one from a checkout instead of installing it:

```
claude --plugin-dir ./token-speed
```

To check and test a change:

```
claude plugin validate ./token-speed
claude plugin test ./token-speed
```

## License

[MIT](LICENSE)
