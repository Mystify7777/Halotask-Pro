import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import LoadingLine from './LoadingLine';
import { ReadProblem } from './ReadNotice';

describe('the loading line', () => {
  it('is a status message that still reads "Loading…", with the spinner hidden from assistive technology', () => {
    render(<LoadingLine />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Loading…');
    expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });

  it('is what a project read shows while it is loading', () => {
    render(<ReadProblem state={{ kind: 'loading' }} what="members" onRetry={() => {}} />);
    expect(screen.getByRole('status').querySelector('[aria-hidden="true"]')).not.toBeNull();
  });
});
