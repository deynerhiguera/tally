import type { DayStatus } from '@shared/domain/evaluate'
import type { HabitTarget } from '@shared/domain/habit'

const isLimit = (target: HabitTarget) => target.type === 'DAILY_LIMIT' || target.type === 'WEEKLY_LIMIT'
const isGoal = (target: HabitTarget) => target.type === 'WEEKLY_GOAL' || target.type === 'MONTHLY_GOAL'

/** Short, habit-aware wording for a day's status. */
export function statusLabel(target: HabitTarget, status: DayStatus): string {
  switch (status) {
    case 'success':
      if (isGoal(target)) return 'Goal reached'
      return isLimit(target) ? 'Within limit' : 'Done'
    case 'fail':
      if (isLimit(target)) return 'Over limit'
      if (isGoal(target)) return 'Goal missed'
      return target.type === 'TARGET_TIME' ? 'Late' : 'Missed'
    case 'pending':
      if (isGoal(target)) return 'In progress'
      return isLimit(target) ? 'On track' : 'To do'
    case 'partial':
      return 'Not scored (partial period)'
    case 'paused':
      return 'Paused'
    case 'rest':
      return 'Optional'
    case 'tracked':
      return 'Logged'
    case 'untracked':
      return 'Not logged'
    case 'inactive':
      return 'Not active'
    case 'future':
      return 'Upcoming'
  }
}
