import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { SUGGESTED_TAGS, tryAddTag } from '../../utils/tagHelpers';
import TagInput from './TagInput';

// Issue #81 — text being typed in the manual tag box survives adding or removing OTHER tags. It is cleared only when the typed
// tag itself is committed. The wrapper is a stateful parent that behaves like the dashboard hooks.

function Harness({ initialTags = [] as string[], suggestions = [] as string[] }) {
  const [tags, setTags] = useState<string[]>(initialTags);
  const [input, setInput] = useState('');
  return (
    <TagInput
      selectedTags={tags}
      inputValue={input}
      onInputValueChange={setInput}
      onAddTag={(raw) => {
        const result = tryAddTag(tags, raw);
        setTags(result.tags);
        return { message: result.message };
      }}
      onRemoveTag={(tag) => setTags((current) => current.filter((item) => item !== tag))}
      suggestedTags={SUGGESTED_TAGS}
      dynamicSuggestions={suggestions}
      placeholder="tag"
    />
  );
}

const box = () => screen.getByRole('combobox') as HTMLInputElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });

describe('TagInput keeps in-progress text (#81)', () => {
  it('keeps the typed text when a preset tag is added', () => {
    render(<Harness />);
    type('side proj');
    fireEvent.click(screen.getByRole('button', { name: 'Work' }));
    expect(box().value).toBe('side proj');
    expect(screen.getByRole('button', { name: 'Work' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps the typed text when a preset tag is removed', () => {
    render(<Harness initialTags={['work']} />);
    type('side proj');
    fireEvent.click(screen.getByRole('button', { name: 'Work' }));
    expect(box().value).toBe('side proj');
    expect(screen.getByRole('button', { name: 'Work' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the typed text when a selected tag is removed with its x button', () => {
    render(<Harness initialTags={['health']} />);
    type('abc');
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag health' }));
    expect(box().value).toBe('abc');
  });

  it('clears the input when the typed tag is committed with Enter or a comma', () => {
    render(<Harness />);
    type('errands');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('');
    expect(screen.getByText('errands')).toBeTruthy();
    type('home');
    fireEvent.keyDown(box(), { key: ',' });
    expect(box().value).toBe('');
  });

  it('clears the input when a dropdown suggestion completes the typed text', () => {
    render(<Harness suggestions={['groceries']} />);
    type('gro');
    fireEvent.focus(box());
    fireEvent.click(screen.getByRole('option', { name: 'groceries' }));
    expect(box().value).toBe('');
  });

  it('keeps the text when a typed tag is refused (existing validation unchanged)', () => {
    render(<Harness initialTags={['a', 'b', 'c', 'd', 'e']} />);
    type('sixth');
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(box().value).toBe('sixth');
  });

  it('starts empty on a fresh mount (reload)', () => {
    render(<Harness />);
    expect(box().value).toBe('');
  });
});
