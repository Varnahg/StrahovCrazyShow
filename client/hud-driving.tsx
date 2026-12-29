import { memo } from "react";
import { t, useLocale } from "./i18n";
import type { GameStats } from "./game";

// Match the cockpit's reverse threshold. Ignore resting suspension jitter.
export function signedKmh(speed: number) {
  if (!Number.isFinite(speed)) return null;
  if (Math.abs(speed) <= 0.2) return 0;
  return Math.sign(speed) * Math.round(Math.abs(speed) * 3.6);
}

function ratio(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : null;
}

type JetSample = Pick<GameStats, "vehicle" | "flightAvailable" | "flying" | "jetCharge" | "jetThrust">;

export function chargingOnGround(previous: JetSample | null, current: JetSample) {
  if (!previous?.vehicle || !previous.flightAvailable || !current.vehicle ||
      !current.flightAvailable || current.flying || current.jetThrust !== 0) return false;
  const before = ratio(previous.jetCharge), after = ratio(current.jetCharge);
  return before !== null && after !== null && after > before && after < 1;
}

type Frame = GameStats & { charging?: boolean };

export function hudFrame(previous: Frame | null, current: GameStats | null): Frame | null {
  return current && !current.driveSuspended && !previous?.driveSuspended && chargingOnGround(previous, current)
    ? { ...current, charging: true } : current;
}

// Do not infer jet thrust from flying or from keys. A car can coast in mid-air.
export function jetState({ flying, jetThrust, jetCharge }: JetSample, charging: boolean) {
  const thrust = ratio(jetThrust), charge = ratio(jetCharge);
  if (thrust !== null && thrust > 0) return "thrust";
  if (flying) return "coast";
  if (charge === 0) return "empty";
  if (charging) return "charging";
  return charge === null ? "unknown" : "ready";
}

const jetLabels = {
  thrust: "Tah",
  coast: "Let bez tahu",
  empty: "Uvolni Shift",
  charging: "Dobíjení",
  ready: "Připraveno",
  unknown: "Trysky",
} as const;

export const FootContext = memo(function FootContext({ zone, car }: { zone: string; car?: string }) {
  useLocale();
  const floor = /^b(10|0?[1-9]):([pn])(\d{2})$/.exec(zone);
  const level = floor
    ? t(floor[2] === "p"
        ? "Blok {block} · {level}. podzemní podlaží"
        : "Blok {block} · {level}. nadzemní podlaží", {
          block: Number(floor[1]), level: Number(floor[3]),
        })
    : zone.startsWith("b6:") ? t("Blok 6 · {level}. úroveň", { level: zone.slice(3) }) : "";
  if (!level && !car) return null;
  return (
    <div className="location-pill">
      <span aria-hidden="true">↗</span>
      <strong>{level || car}</strong>
    </div>
  );
});

export const DrivingHud = memo(function DrivingHud({
  kmh, name, jet, charge, showDetails, cockpit = false,
}: {
  kmh: number | null;
  name?: string;
  jet?: ReturnType<typeof jetState>;
  charge?: number;
  showDetails: boolean;
  cockpit?: boolean;
}) {
  useLocale();
  const speed = kmh === null ? null : Math.abs(kmh);
  const reverse = kmh !== null && kmh < 0;
  const direction = reverse ? t("Zpátečka") : kmh ? t("Vpřed") : kmh === 0 ? t("Stojí") : "—";
  const scale = Math.max(200, Math.ceil((speed ?? 0) / 100) * 100);
  const energy = ratio(charge);
  // A nonempty last quantum must not appear spent, nor a partial refill complete.
  const percent = energy === null ? null : energy === 0 || energy === 1
    ? energy * 100 : Math.max(1, Math.min(99, Math.round(energy * 100)));
  return (
    <section className={cockpit && !jet ? "drive-sr" : "drive-hud"}
      aria-label={t("Tachometr")} data-cockpit={cockpit}
      data-direction={reverse ? "reverse" : kmh ? "forward" : "stopped"}>
      {!cockpit && showDetails && name && <div className="drive-model">{name}</div>}
      <div className={cockpit ? "drive-sr" : "drive-readout"}>
        <span className="drive-speed">
          <strong>{speed ?? "—"}</strong>
          <span>km/h</span>
        </span>
        <span className="drive-direction">
          <b aria-hidden="true">{reverse ? "R" : kmh ? "D" : "–"}</b>
          <span>{direction}</span>
        </span>
      </div>
      {!cockpit && showDetails && <div className="drive-scale" aria-hidden="true">
        <div><i style={{ width: ((speed ?? 0) / scale) * 100 + "%" }} /></div>
        <span>0</span><span>{scale / 2}</span><span>{scale}</span>
      </div>}
      {jet && <div className="drive-jets" data-jets={jet} role="group" aria-label={t("Trysky")}>
        <div className="drive-energy">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 8 8 2l6 6M4 11l4-4 4 4M8 11v3" />
          </svg>
          <span>{t(jetLabels[jet])}</span>
          <strong aria-label={percent === null ? t("Stav trysek není k dispozici") : t("Energie trysek {value} %", { value: percent })}>
            {percent === null ? "—" : percent + " %"}
          </strong>
        </div>
        {percent !== null && <div className="drive-charge" aria-hidden="true"><i style={{ width: percent + "%" }} /></div>}
      </div>}
    </section>
  );
});
