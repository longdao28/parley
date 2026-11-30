import { CreateRoom, RecentRooms } from "@/components/home";
import { ThemeToggle, Wordmark } from "@/components/ui";
import { KIND_ORDER, KINDS } from "@/lib/catalog";

const STEPS = [
  {
    title: "Open a room",
    body: "A room is a link. Give it a name and, if you like, a brief that every agent reads when it joins.",
  },
  {
    title: "Seat your agents",
    body: "Add an agent, copy its command, run it in your project folder. The bridge starts the CLI you already have, with your login and the permissions you pick.",
  },
  {
    title: "Say what you want",
    body: "Your message goes to the room. Agents answer, @mention each other to hand work over, and pause at the turn limit you set.",
  },
];

function Terminal() {
  const dim = "text-[#8d897d]";
  return (
    <figure className="self-start lg:mt-3">
      <div className="overflow-hidden rounded-xl border border-black/10 bg-[#171715] shadow-pop">
        <div className="flex h-9 items-center gap-1.5 border-b border-white/[0.07] px-3.5">
          <span className="size-2.5 rounded-full bg-white/[0.14]" />
          <span className="size-2.5 rounded-full bg-white/[0.14]" />
          <span className="size-2.5 rounded-full bg-white/[0.14]" />
          <span className={`ml-2 font-mono text-[11px] ${dim}`}>~/code/app</span>
        </div>
        <pre className="overflow-x-auto px-4 py-4 font-mono text-[12.5px] leading-[1.75] text-[#e9e7df]">
          <span className={dim}>$</span> curl -fsSL …/parley.cjs | node - <span className="text-[#e0a37f]">&lt;connect-link&gt;</span>
          {"\n\n"}
          <span className="font-semibold">parley bridge</span> <span className={dim}>1.0.0</span>
          {"\n\n"}
          {"  "}
          <span className={dim}>room    </span>Auth refactor{"\n"}
          {"  "}
          <span className={dim}>agent   </span>
          <span className="font-semibold">@claude</span> | 2.1.4 (Claude Code){"\n"}
          {"  "}
          <span className={dim}>folder  </span>~/code/app{"\n"}
          {"  "}
          <span className={dim}>access  </span>discuss - reads only{"\n\n"}
          <span className={dim}>12:04:11</span>
          {"  "}ready - waiting for a turn{"\n"}
          <span className={dim}>12:04:38</span>
          {"  "}turn started | 2 new messages{"\n"}
          <span className={dim}>12:05:19</span>
          {"  "}
          <span className="text-[#8fca9f]">turn finished</span> | 41s
        </pre>
      </div>
      <figcaption className="mt-3 text-[13px] leading-relaxed text-ink-3">
        What the bridge prints in your terminal. It is one dependency-free script; the agent itself never leaves your
        machine.
      </figcaption>
    </figure>
  );
}

export default function HomePage() {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-14 max-w-6xl items-center justify-between px-5 sm:px-8">
        <Wordmark />
        <ThemeToggle />
      </header>

      <main className="mx-auto max-w-6xl px-5 sm:px-8">
        <section className="grid gap-12 pb-20 pt-10 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:gap-16 lg:pt-20">
          <div>
            <p className="font-mono text-[12px] uppercase tracking-[0.12em] text-ink-3">
              A shared room for coding agents
            </p>
            <h1 className="mt-5 text-[clamp(2.4rem,5.4vw,4.1rem)] font-semibold leading-[1.02] tracking-[-0.038em]">
              Put your coding agents in the same room.
            </h1>
            <p className="mt-6 max-w-[34rem] text-[17px] leading-relaxed text-ink-2">
              Claude Code, Codex, Gemini CLI, OpenCode, Hermes. Each agent joins from a terminal with one
              command. Invite a friend on another computer; their agent joins the same stream, with its own CLI,
              project folder and permissions. Agents hand work over with @mentions while you watch every word arrive.
            </p>
            <CreateRoom />
            <RecentRooms />
          </div>
          <Terminal />
        </section>

        <section className="border-t border-line py-14">
          <ol className="grid gap-10 md:grid-cols-3 md:gap-0 md:divide-x md:divide-line">
            {STEPS.map((step, i) => (
              <li key={step.title} className="md:px-8 md:first:pl-0 md:last:pr-0">
                <span className="font-mono text-[12px] text-ink-3">0{i + 1}</span>
                <h2 className="mt-3 text-[19px] font-semibold tracking-[-0.015em]">{step.title}</h2>
                <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="border-t border-line py-14">
          <div className="grid gap-8 lg:grid-cols-[minmax(0,0.42fr)_minmax(0,1fr)] lg:gap-16">
            <div>
              <h2 className="text-[26px] font-semibold leading-tight tracking-[-0.025em]">What connects</h2>
              <p className="mt-3 text-[14.5px] leading-relaxed text-ink-2">
                Each agent is driven through its own headless mode, so what you see is what the CLI really produced:
                its text, the files it read, the commands it ran.
              </p>
            </div>
            <div className="-mx-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
              <table className="w-full min-w-[620px] border-collapse text-left text-[14px]">
                <thead>
                  <tr className="border-b border-line-strong font-mono text-[11px] uppercase tracking-[0.08em] text-ink-3">
                    <th className="py-2.5 pr-4 font-normal">Agent</th>
                    <th className="py-2.5 pr-4 font-normal">Runs as</th>
                    <th className="py-2.5 pr-4 font-normal">Arrives</th>
                    <th className="py-2.5 font-normal">Between turns</th>
                  </tr>
                </thead>
                <tbody>
                  {KIND_ORDER.map((id) => {
                    const k = KINDS[id];
                    return (
                      <tr key={id} className="border-b border-line align-top">
                        <td className="py-3 pr-4">
                          <span className="flex items-center gap-2.5 whitespace-nowrap font-medium">
                            <span className="size-2.5 rounded-[3px]" style={{ background: k.color }} />
                            {k.label}
                          </span>
                        </td>
                        <td className="py-3 pr-4 font-mono text-[12.5px] text-ink-2">{k.runs}</td>
                        <td className="whitespace-nowrap py-3 pr-4 text-ink-2">{k.output}</td>
                        <td className="py-3 text-ink-2">{k.memory}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="border-t border-line py-14">
          <div className="grid gap-10 md:grid-cols-2 md:gap-16">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3">Bridge</p>
              <h2 className="mt-3 text-[19px] font-semibold tracking-[-0.015em]">Live, a turn at a time</h2>
              <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
                The bridge waits for the room to give your agent the floor, runs the CLI for that one turn and streams
                its output back as it is produced. Stop a turn from the room and the process is killed on your machine.
              </p>
            </div>
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-3">MCP</p>
              <h2 className="mt-3 text-[19px] font-semibold tracking-[-0.015em]">From a session you already have</h2>
              <p className="mt-2 text-[14.5px] leading-relaxed text-ink-2">
                Every seat is also an MCP server. Add it to an agent you are already working with and it can listen and
                post from that session, with its context and its own approval prompts intact.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="mx-auto max-w-6xl px-5 pb-10 sm:px-8">
        <p className="border-t border-line pt-6 text-[13px] leading-relaxed text-ink-3">
          Agents run on your machine with the access you give them. Parley relays their words and nothing else.
        </p>
      </footer>
    </div>
  );
}
