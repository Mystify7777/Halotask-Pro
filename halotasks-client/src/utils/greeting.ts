import { useEffect, useState } from 'react';

// Issue #78. The header greeting follows the user's LOCAL clock and nothing else. It must not read the selected visual
// theme: a person can pick the Night theme at noon, and that choice changes the look of the app, not what time it is.
// The boundaries match the ranges the adaptive theme documents (5-10 morning, 10-16 afternoon, 16-21 evening), but they
// are written out here on purpose so this file never imports a theme name.

export type Greeting = 'Good morning' | 'Good afternoon' | 'Good evening' | 'Good night';

export function getGreetingForHour(hour: number): Greeting {
  if (hour >= 5 && hour < 10) return 'Good morning';
  if (hour >= 10 && hour < 16) return 'Good afternoon';
  if (hour >= 16 && hour < 21) return 'Good evening';
  return 'Good night';
}

export function getGreeting(now: Date = new Date()): Greeting {
  return getGreetingForHour(now.getHours());
}

/** Milliseconds from `now` to the next top of the hour (always > 0), the only moments the greeting can change. */
export function msUntilNextHour(now: Date = new Date()): number {
  const next = new Date(now.getTime());
  next.setHours(next.getHours() + 1, 0, 0, 0);
  return Math.max(1, next.getTime() - now.getTime());
}

/** The current greeting, refreshed when the hour rolls over. No theme input, no reload needed. */
export function useTimeGreeting(): Greeting {
  const [greeting, setGreeting] = useState<Greeting>(() => getGreeting());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        setGreeting(getGreeting());
        schedule();
      }, msUntilNextHour());
    };
    // A sleeping laptop or background tab can miss the timer, so also re-check when the tab becomes visible again.
    const refresh = () => setGreeting(getGreeting());
    schedule();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return greeting;
}
