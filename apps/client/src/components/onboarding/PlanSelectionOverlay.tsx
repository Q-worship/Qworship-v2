import { useState } from 'react'
import { TRIAL_DAYS } from '@qworship/shared'
import { PlanIntervalToggle } from '@/components/plans/PlanIntervalToggle'
import { PlanOptionCards } from '@/components/plans/PlanOptionCards'

/**
 * The plans, as signup shows them: the same cards as the in-app plan modal and
 * the billing screen, so nobody signs up against a different product.
 *
 * It sells nothing. Everybody starts on the trial with no card asked for, so
 * there is one live button, and Free says when it applies rather than
 * offering a choice that would lead to the same place.
 */
export function PlanSelectionOverlay({ onStartFreeTrial }: { onStartFreeTrial: () => void }) {
  const [interval, setInterval] = useState<'month' | 'year'>('year')

  return (
    <div className="bg-account-bg px-6 py-8 text-white sm:px-10">
      <header className="mx-auto max-w-2xl text-center">
        <h1 className="text-2xl font-bold sm:text-3xl">
          Select a plan for <span className="text-[#ff2d8a]">Q-worship Cloud</span>
        </h1>
        <p className="mt-3 text-sm text-gray-400">
          Try everything in Standard free for {TRIAL_DAYS} days. No card required.
        </p>
        <PlanIntervalToggle interval={interval} onChange={setInterval} />
      </header>

      <div className="mt-10">
        <PlanOptionCards
          interval={interval}
          currentPlanId={null}
          canManage
          busy={false}
          onChoosePaid={onStartFreeTrial}
          paidLabel={`Start ${TRIAL_DAYS}-day free trial`}
          freeLabel="Yours after the trial"
        />
      </div>
    </div>
  )
}
