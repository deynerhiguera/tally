import { Route, Routes } from 'react-router'
import { Layout } from './components/Layout'
import { TodayPage } from './pages/TodayPage'
import { MonthPage } from './pages/MonthPage'
import { HabitsPage } from './pages/HabitsPage'
import { HabitDetailPage } from './pages/HabitDetailPage'
import { HabitFormPage } from './pages/HabitFormPage'
import { GoalFormPage } from './pages/GoalFormPage'
import { GoalsPage } from './pages/GoalsPage'
import { ReviewPage } from './pages/ReviewPage'
import { SettingsPage } from './pages/SettingsPage'

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<TodayPage />} />
        <Route path="month" element={<MonthPage />} />
        <Route path="habits" element={<HabitsPage />} />
        <Route path="habits/new" element={<HabitFormPage />} />
        <Route path="habits/:habitId" element={<HabitDetailPage />} />
        <Route path="habits/:habitId/edit" element={<HabitFormPage />} />
        <Route path="goals" element={<GoalsPage />} />
        <Route path="goals/new" element={<GoalFormPage />} />
        <Route path="goals/:goalId/edit" element={<GoalFormPage />} />
        <Route path="review" element={<ReviewPage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  )
}
