import { PLANS, TRIAL_DAYS, TRIAL_HOURS } from '@qworship/shared'

/**
 * What the trial actually includes, read from the catalog.
 *
 * It used to be a hand-written list, and every line of it had drifted:
 * "Cloud Pro", "6+ Bibles", a five-branch discount that does not exist, and
 * two things (the slide canvas, PowerPoint) that free has in full. A trial
 * is Standard for thirty days, so Standard's own card is the only honest
 * source — and it stays honest when the catalog changes, which is the whole
 * reason prices and allowances live in one file.
 *
 * The hours line is prepended rather than taken from the card, because the
 * trial's two hours are NOT Standard's thirty: they are one budget for the
 * whole run. That is the single most surprising thing about the trial and
 * the thing a church most needs to hear before it starts.
 */
const trialFeatures = [
  `${TRIAL_HOURS} hrs of hands-free Scripture & transcription for the whole trial`,
  ...PLANS.standard.features.filter((feature) => !/hrs\/month/.test(feature)),
] as const

const iconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
}

function TrialIconLayers() {
  return (
    <svg {...iconProps}>
      <path d="M12 2 2 7l10 5 10-5-10-5z" />
      <path d="m2 17 10 5 10-5" />
      <path d="m2 12 10 5 10-5" />
    </svg>
  )
}

function TrialIconCalendar() {
  return (
    <svg {...iconProps}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  )
}

function TrialIconCalendarClock() {
  return (
    <svg {...iconProps}>
      <path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5" />
      <path d="M16 2v4M8 2v4M3 10h5" />
      <circle cx="16" cy="16" r="6" />
      <path d="M16 14v2l1 1" />
    </svg>
  )
}

function TrialIconWarning() {
  return (
    <svg {...iconProps}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  )
}

interface TrialWelcomeModalProps {
  onStartTrial: () => void
}

export function TrialWelcomeModal({ onStartTrial }: TrialWelcomeModalProps) {
  return (
    <div className="trial-welcome">
      <header className="trial-welcome__header">
        <h1 className="trial-welcome__title">
          Welcome to Your{' '}
          <span className="trial-welcome__title-accent">
            Q-worship Standard, free for {TRIAL_DAYS} days
          </span>
        </h1>
        <p className="trial-welcome__subtitle">
          Your free trial begins now and runs for a period of {TRIAL_DAYS} days.
          Every part of the Standard plan is open while it does.
        </p>
        <p className="trial-welcome__section-label">
          What&apos;s included in your free trial
        </p>
      </header>

      <div className="trial-welcome__grid">
        <section className="trial-welcome__card trial-welcome__card--features">
          <div className="trial-welcome__card-head">
            <span className="trial-welcome__icon trial-welcome__icon--purple" aria-hidden="true">
              <TrialIconLayers />
            </span>
            <h2 className="trial-welcome__card-title">
              Features
            </h2>
          </div>
          <ul className="trial-welcome__list">
            {trialFeatures.map((feature) => (
              <li key={feature} className="trial-welcome__list-item">
                <span className="trial-welcome__check" aria-hidden="true" />
                {feature}
              </li>
            ))}
          </ul>
          <p className="trial-welcome__footnote">
            ... and everything on the free plan, which you keep afterwards.
          </p>
        </section>

        <div className="trial-welcome__stack">
          <section className="trial-welcome__card">
            <div className="trial-welcome__card-head">
              <span className="trial-welcome__icon trial-welcome__icon--teal" aria-hidden="true">
                <TrialIconCalendar />
              </span>
              <h2 className="trial-welcome__card-title">
                Trial Duration
              </h2>
            </div>
            <p className="trial-welcome__card-body">
              Your trial starts today and runs for{' '}
              <strong className="trial-welcome__emphasis">{TRIAL_DAYS} full days</strong>.
              We&apos;ll remind you in the app as it nears its end.
            </p>
          </section>

          <section className="trial-welcome__card">
            <div className="trial-welcome__card-head">
              <span className="trial-welcome__icon trial-welcome__icon--teal" aria-hidden="true">
                <TrialIconCalendarClock />
              </span>
              <h2 className="trial-welcome__card-title">
                What happens after my free trial
              </h2>
            </div>
            <p className="trial-welcome__card-body">
              Nothing is locked and nothing is deleted. If you choose no plan,
              your church simply carries on free — songs, media, slides and
              orders of service exactly as you left them, with the KJV
              hands-free Bible and {PLANS.free.includedHours} hours a month.
            </p>
          </section>
        </div>

        <section className="trial-welcome__card">
          <div className="trial-welcome__card-head">
            <span className="trial-welcome__icon trial-welcome__icon--yellow" aria-hidden="true">
              <TrialIconWarning />
            </span>
            <h2 className="trial-welcome__card-title">
              Important
            </h2>
          </div>
          <p className="trial-welcome__card-body">
            No card is asked for, now or at the end. The one thing to watch is
            time: the {TRIAL_HOURS} hands-free hours are one allowance for the
            whole {TRIAL_DAYS} days, not {TRIAL_HOURS} a month. Spending them
            quiets hands-free Bible alone — every other feature stays open
            until day {TRIAL_DAYS}.
          </p>
        </section>
      </div>

      <footer className="trial-welcome__footer">
        <button type="button" className="trial-welcome__cta" onClick={onStartTrial}>
          Start free Trial
        </button>
        <p className="trial-welcome__demo">
          Need a demo?{' '}
          <a href="/about" className="trial-welcome__demo-link">
            Book here
          </a>
        </p>
      </footer>
    </div>
  )
}
