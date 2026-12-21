import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import TaskCreateForm, { type TaskCreateFormProps } from './TaskCreateForm';

// Issue #79 — the title is visibly required, the disabled Add Task button says why, and the AI entry point is shown
// wherever the form is given the AI handlers. A stateful parent keeps the title real, like the dashboard does.

const base = (over: Partial<TaskCreateFormProps> = {}): TaskCreateFormProps => ({
  title: '',
  priority: 'medium',
  dueDate: '',
  dueTime: '',
  startTime: '',
  estimatedMinutes: '',
  creatingTask: false,
  tags: [],
  tagInput: '',
  tagSuggestions: [],
  onSubmit: vi.fn((event) => event.preventDefault()),
  onTitleChange: vi.fn(),
  onPriorityChange: vi.fn(),
  onDueDateChange: vi.fn(),
  onDueTimeChange: vi.fn(),
  onStartTimeChange: vi.fn(),
  onEstimatedMinutesChange: vi.fn(),
  onTagInputChange: vi.fn(),
  onAddTag: vi.fn(() => ({ message: null })),
  onRemoveTag: vi.fn(),
  ...over,
});

function Stateful(props: Partial<TaskCreateFormProps>) {
  const [title, setTitle] = useState('');
  return <TaskCreateForm {...base({ ...props, title, onTitleChange: setTitle })} />;
}

const titleBox = () => screen.getByRole('textbox', { name: 'Task title' });
const addButton = () => screen.getByRole('button', { name: 'Add Task' });
const HINT = /Task title is required/;

describe('required title and the disabled Add Task button', () => {
  it('marks the title as required, visibly and for assistive technology', () => {
    render(<TaskCreateForm {...base()} />);
    expect(titleBox()).toBeRequired();
    expect(titleBox()).toHaveAttribute('aria-required', 'true');
    expect(titleBox()).toHaveAttribute('placeholder', 'Task title (required)');
  });

  it('explains why Add Task is disabled, and ties that text to the field and the button', () => {
    render(<TaskCreateForm {...base()} />);
    expect(addButton()).toBeDisabled();
    expect(titleBox()).toHaveAccessibleDescription(HINT);
    expect(addButton()).toHaveAccessibleDescription(HINT);
    expect(screen.getByText(HINT)).toBeVisible(); // text, not colour alone
  });

  it('a title made only of spaces is still missing', async () => {
    const user = userEvent.setup();
    render(<Stateful />);
    await user.type(titleBox(), '   ');
    expect(addButton()).toBeDisabled();
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it('typing a real title clears the message and enables Add Task', async () => {
    const user = userEvent.setup();
    render(<Stateful />);
    await user.type(titleBox(), 'Buy milk');
    expect(addButton()).toBeEnabled();
    expect(screen.queryByText(HINT)).toBeNull();
    expect(titleBox()).not.toHaveAttribute('aria-describedby');
    expect(addButton()).not.toHaveAttribute('aria-describedby');
  });

  it('deleting the title brings the message back', async () => {
    const user = userEvent.setup();
    render(<Stateful />);
    await user.type(titleBox(), 'x');
    await user.clear(titleBox());
    expect(addButton()).toBeDisabled();
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it('an empty title cannot be submitted, a valid one can', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(<Stateful onSubmit={onSubmit} />);
    await user.click(addButton()); // disabled: nothing happens
    await user.type(titleBox(), '{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
    await user.type(titleBox(), 'Pay rent');
    await user.click(addButton());
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('two forms on one page (sidebar and sheet) never share the hint id', () => {
    render(
      <>
        <TaskCreateForm {...base()} />
        <TaskCreateForm {...base()} />
      </>,
    );
    const ids = screen.getAllByText(HINT).map((node) => node.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('Add Task keeps its wording and still shows Saving… while a create is in flight', () => {
    render(<TaskCreateForm {...base({ title: 'x', creatingTask: true })} />);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  });
});

describe('AI task creation entry point', () => {
  it('is shown, next to the title, when the AI handlers are provided', () => {
    render(<TaskCreateForm {...base({ onAiOpen: vi.fn(), aiPhase: 'idle' })} />);
    expect(screen.getByRole('button', { name: 'Create tasks with AI' })).toBeVisible();
  });

  it('is not shown when the form has no AI handlers', () => {
    render(<TaskCreateForm {...base()} />);
    expect(screen.queryByRole('button', { name: 'Create tasks with AI' })).toBeNull();
  });

  it('calls the existing open handler and does not submit the form', async () => {
    const user = userEvent.setup();
    const onAiOpen = vi.fn();
    const onSubmit = vi.fn((event) => event.preventDefault());
    render(<TaskCreateForm {...base({ title: 'x', onAiOpen, onSubmit, aiPhase: 'idle' })} />);
    await user.click(screen.getByRole('button', { name: 'Create tasks with AI' }));
    expect(onAiOpen).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('while the AI panel is open the manual fields and their requirement message are replaced by it', () => {
    render(
      <TaskCreateForm
        {...base({
          onAiOpen: vi.fn(), onAiClose: vi.fn(), onAiPromptChange: vi.fn(), onAiParse: vi.fn(),
          onAiRemoveDraft: vi.fn(), onAiConfirm: vi.fn(), aiPhase: 'input', aiPrompt: '', aiDrafts: [],
        })}
      />,
    );
    expect(screen.getByRole('region', { name: 'AI task creation' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Task' })).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});
