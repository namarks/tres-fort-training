import './trainingProgram.css';

/** Keep the existing program URL for saved links and the iPhone handoff. */
export function PlanTabs({ current }: { current: 'schedule' | 'block' | 'workouts' }) {
  return (
    <header className="training-frame plan-heading">
      <h1>Plan</h1>
      <nav className="plan-tabs" aria-label="Plan sections">
        <a href="#plan" aria-current={current === 'schedule' ? 'page' : undefined}>Schedule</a>
        <a href="#block" aria-current={current === 'block' ? 'page' : undefined}>Training program</a>
        <a href="#workouts" aria-current={current === 'workouts' ? 'page' : undefined}>Workouts</a>
      </nav>
    </header>
  );
}
