// Forbrugsviser (usage meter) in the top of the SkoleGPT chat: how many tokens
// SkoleGPT has written in the chat, and an estimate of the energy used.
import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChatSession } from "../store";
import { getMessageTextContent } from "../utils";
import { estimateTokenLength } from "../utils/token";
import EnergyIcon from "../icons/energy.svg";

// Energy model supplied by SkoleGPT: 0.037 Wh per 500 generated tokens,
// already including 3× system overhead. It is not a live energy measurement.
const WH_PER_TOKEN = 0.037 / 500;

// What the energy is compared with. Approximate powers derived from the chart
// supplied by SkoleGPT, one consistent power per device.
const ENERGY_EXAMPLES = [
  { action: "At have en LED-pære tændt i", watts: 10 },
  { action: "At støvsuge i", watts: 1000 },
  { action: "At bruge en bærbar computer i", watts: 40 },
  { action: "At køre en bordventilator i", watts: 30 },
  { action: "At se tv i", watts: 100 },
  { action: "At bruge en hårtørrer i", watts: 2000 },
  { action: "At bruge en mikrobølgeovn i", watts: 1200 },
];

const ENERGY_REPORT_URL =
  "https://skolegpt.dk/wp-content/uploads/2026/08/EnergirapportSkoleGPT.pdf";

const numberFormat = new Intl.NumberFormat("da-DK");
const whFormat = new Intl.NumberFormat("da-DK", {
  minimumFractionDigits: 3,
  maximumFractionDigits: 3,
});
const decimalFormat = new Intl.NumberFormat("da-DK", {
  maximumFractionDigits: 1,
});

// Each digit is a column of 0-9 (three times, so it can roll past 9 and on
// to 0) that is moved up so only the right digit shows.
const DIGIT_COLUMN = Array.from({ length: 30 }, (_, n) => (
  <span key={n}>{n % 10}</span>
));
const ROLL_DURATION = 1300; // ms, plus a little more per digit
const ROLL_EASING = "cubic-bezier(.2,.65,.25,1)";

// Tokens SkoleGPT has written in the chat, estimated from the length of its
// answers, as the server's own count is not kept. An answer counts once it is
// done, so the numbers roll once per answer and not on every streamed word.
function chatTokens(session: ChatSession) {
  const tokens = session.messages
    .filter((m) => m.role === "assistant" && !m.isError && !m.streaming)
    .reduce((sum, m) => sum + estimateTokenLength(getMessageTextContent(m)), 0);
  return Math.round(tokens);
}

// e.g. "12 sekunder" or "1 minut og 5 sekunder"
function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 sekunder";
  if (seconds < 0.1) return "under 0,1 sekund";
  if (seconds < 10) {
    const rounded = Math.round(seconds * 10) / 10;
    return `${decimalFormat.format(rounded)} ${rounded <= 1 ? "sekund" : "sekunder"}`;
  }
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const parts = [];
  if (hours) {
    parts.push(
      `${decimalFormat.format(hours)} ${hours === 1 ? "time" : "timer"}`,
    );
  }
  if (minutes) parts.push(`${minutes} ${minutes === 1 ? "minut" : "minutter"}`);
  if (rest) parts.push(`${rest} ${rest === 1 ? "sekund" : "sekunder"}`);
  return parts.join(" og ");
}

function prefersReducedMotion() {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function HelpIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9a2.5 2.5 0 0 1 5 0c0 2-2.5 2-2.5 4" />
      <path d="M12 16v1" />
    </svg>
  );
}

// A number whose digits roll from the last value to the new one, like a
// mechanical counter. Only the digits that change move. value is a whole
// number; text is how it is written (e.g. 35 written as "0,035").
function RollingNumber(props: { value: number; text: string; label: string }) {
  const outputRef = useRef<HTMLOutputElement>(null);
  const lastValue = useRef<number | null>(null);

  // before the screen is drawn, so the new digit is not seen before it rolls
  useLayoutEffect(() => {
    const from = lastValue.current;
    lastValue.current = props.value;
    const output = outputRef.current;
    // no rolling the first time, when nothing changed, or if the user has
    // asked for less motion
    if (!output || from === null || from === props.value) return;
    if (prefersReducedMotion()) return;

    output.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    const digits = props.text.replace(/\D/g, "");
    const fromDigits = String(from).padStart(digits.length, "0");
    const columns = output.querySelectorAll<HTMLElement>(".sgv-meter-track");
    columns.forEach((column, i) => {
      const place = 10 ** (digits.length - i - 1);
      if (Math.floor(from / place) === Math.floor(props.value / place)) return;
      const oldDigit = Number(fromDigits[i]);
      const newDigit = Number(digits[i]);
      // always roll forward: from 8 to 2 goes 8, 9, 0, 1, 2
      const end = newDigit + (newDigit <= oldDigit ? 10 : 0);
      column.animate(
        [
          { transform: `translateY(-${oldDigit}em)` },
          { transform: `translateY(-${end}em)` },
        ],
        { duration: ROLL_DURATION + (i + 1) * 30, easing: ROLL_EASING },
      );
    });
  }, [props.value, props.text]);

  return (
    <output
      ref={outputRef}
      className="sgv-meter-number"
      aria-live="off"
      aria-label={props.label}
    >
      {Array.from(props.text).map((char, i) =>
        /\d/.test(char) ? (
          <span key={i} className="sgv-meter-digit" aria-hidden="true">
            <span
              className="sgv-meter-track"
              style={{ transform: `translateY(-${char}em)` }}
            >
              {DIGIT_COLUMN}
            </span>
          </span>
        ) : (
          <span key={i} className="sgv-meter-separator" aria-hidden="true">
            {char}
          </span>
        ),
      )}
    </output>
  );
}

// The meter for one chat. tokens is the chat's total so far.
function Meter(props: { tokens: number }) {
  const id = useId();
  const tokensDialog = useRef<HTMLDialogElement>(null);
  const energyDialog = useRef<HTMLDialogElement>(null);

  // the count only goes up: an answer that is deleted or written again has
  // still used energy
  const [tokens, setTokens] = useState(props.tokens);
  if (props.tokens > tokens) setTokens(props.tokens);

  // starts at the last example, so the first time the pop-up opens it shows
  // the first one. Each time it opens, it shows the next.
  const [exampleIndex, setExampleIndex] = useState(ENERGY_EXAMPLES.length - 1);
  const showNextExample = () =>
    setExampleIndex((i) => (i + 1) % ENERGY_EXAMPLES.length);

  const wh = tokens * WH_PER_TOKEN;
  const whThousandths = Math.round(wh * 1000);
  const example = ENERGY_EXAMPLES[exampleIndex];
  const exampleSeconds = (wh * 3600) / example.watts;

  return (
    <div className="usage-meter sgv-meter" lang="da">
      <div
        className="sgv-meter-card"
        role="group"
        aria-label="Tokens og estimeret energi"
      >
        {/* a span, as SkoleGPT's dark mode greys out svgs that sit directly
            in a div */}
        <span className="sgv-meter-icon" aria-hidden="true">
          <EnergyIcon />
        </span>
        {/* each metric on one line: "0,035 Wh Energi ?" and "469 Tokens ?" */}
        <div
          className="sgv-meter-metric"
          title="Estimat: 500 genererede tokens = 0,037 Wh, inklusive 3× systemoverhead."
        >
          <div className="sgv-meter-reading">
            <RollingNumber
              value={whThousandths}
              text={whFormat.format(whThousandths / 1000)}
              label={`${whFormat.format(wh)} watt-timer, estimeret`}
            />
            <span className="sgv-meter-unit">Wh</span>
          </div>
          <span className="sgv-meter-label">Energi</span>
          <button
            type="button"
            className="sgv-meter-help"
            aria-label="Hvad svarer energien til?"
            aria-haspopup="dialog"
            aria-controls={`${id}-energy`}
            onClick={() => {
              showNextExample();
              energyDialog.current?.showModal();
            }}
          >
            <HelpIcon />
          </button>
        </div>

        <div className="sgv-meter-metric">
          <RollingNumber
            value={tokens}
            text={numberFormat.format(tokens)}
            label={`${numberFormat.format(tokens)} genererede tokens`}
          />
          <span className="sgv-meter-label">Tokens</span>
          <button
            type="button"
            className="sgv-meter-help"
            aria-label="Hvad er tokens?"
            aria-haspopup="dialog"
            aria-controls={`${id}-tokens`}
            onClick={() => tokensDialog.current?.showModal()}
          >
            <HelpIcon />
          </button>
        </div>
      </div>

      <dialog
        ref={tokensDialog}
        className="sgv-meter-dialog"
        id={`${id}-tokens`}
        aria-labelledby={`${id}-tokens-title`}
      >
        <div className="sgv-meter-heading">
          <h2 id={`${id}-tokens-title`}>Hvad er tokens?</h2>
          <button
            type="button"
            className="sgv-meter-close"
            aria-label="Luk"
            onClick={() => tokensDialog.current?.close()}
          >
            ×
          </button>
        </div>
        <p>
          SkoleGPT bygger sine svar af små tekststykker. De hedder{" "}
          <strong>tokens</strong>. Et token kan være et helt ord, en del af et
          ord eller et tegn.
        </p>
        <div className="sgv-meter-explanation">
          <strong>Tælleren gælder denne chat</strong>
          <p>
            Den tæller de tokens, SkoleGPT har skrevet i sine svar i denne chat.
            Starter du en ny chat, starter tælleren forfra.
          </p>
        </div>
        <p>
          Korte svar bruger som regel færre tokens end lange svar. Dine egne
          beskeder tæller ikke med i denne viser.
        </p>
        <p className="sgv-meter-footnote">
          Antallet er et skøn ud fra længden af SkoleGPTs svar.
        </p>
      </dialog>

      <dialog
        ref={energyDialog}
        className="sgv-meter-dialog"
        id={`${id}-energy`}
        aria-labelledby={`${id}-energy-title`}
      >
        <div className="sgv-meter-heading">
          <h2 id={`${id}-energy-title`}>Hvad svarer energien til?</h2>
          <button
            type="button"
            className="sgv-meter-close"
            aria-label="Luk"
            onClick={() => energyDialog.current?.close()}
          >
            ×
          </button>
        </div>
        <div className="sgv-meter-comparison" aria-live="polite" aria-atomic>
          <span>{whFormat.format(wh)} Wh · estimeret for denne chat</span>
          {tokens === 0 ? (
            <p>Der er endnu ikke brugt energi i denne chat.</p>
          ) : (
            <>
              <p>
                Chatten har indtil videre brugt energi, der svarer til cirka:
              </p>
              <strong>{example.action}</strong>
              <span className="sgv-meter-duration">
                {formatDuration(exampleSeconds)}
              </span>
            </>
          )}
        </div>
        {tokens > 0 && (
          <button
            type="button"
            className="sgv-meter-button"
            onClick={showNextExample}
          >
            Vis et andet eksempel
          </button>
        )}
        <p>
          Wh betyder <strong>watt-timer</strong> og er en måde at måle energi
          på. Her beregner vi et estimat ud fra chattens tokens: 500 tokens
          skrevet af SkoleGPT svarer til cirka 0,037 Wh. Beregningen inkluderer
          ekstra energi til systemet (3×).
        </p>
        <a
          className="sgv-meter-button"
          href={ENERGY_REPORT_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          Læs SkoleGPTs energirapport ↗
          <span className="sgv-meter-sr"> (åbner i en ny fane)</span>
        </a>
        <p className="sgv-meter-footnote">
          Vi måler ikke strømmen direkte. Sammenligningerne er cirka-tal;
          apparater bruger forskelligt. Din egen computer og skærm er ikke med i
          estimatet.
        </p>
      </dialog>
    </div>
  );
}

export function UsageMeter(props: { session: ChatSession }) {
  // a new chat gets a new meter, so it starts from that chat's own total
  // without rolling
  return <Meter key={props.session.id} tokens={chatTokens(props.session)} />;
}
