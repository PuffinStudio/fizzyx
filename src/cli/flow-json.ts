import type { Card, Comment } from "../domain/models";
import { escapeRemoteText, hasAttachments } from "../use-cases/attachments";
import { markdownishText } from "../use-cases/flow-card-content";

export type FlowBreadcrumb = {
  action: string;
  cmd: string;
  description: string;
};

/**
 * One line, no indentation: the envelope is read by programs and agents, and pretty-printing
 * roughly doubled its size for no reader.
 */
export const flowJson = (
  data: unknown,
  summary: string,
  breadcrumbs: ReadonlyArray<FlowBreadcrumb> = [],
): string =>
  JSON.stringify({
    ok: true,
    data,
    summary,
    ...(breadcrumbs.length > 0 ? { breadcrumbs } : {}),
  });

export interface LeanCard {
  number: number;
  title: string;
  column: string | null;
  assignees: ReadonlyArray<string>;
  steps?: { done: number; total: number };
  closed?: true;
}

/**
 * What a card list needs to answer "which card": the description (plain and HTML) made a
 * two-card list tens of thousands of characters. `--full` returns the untouched cards.
 */
export const leanCard = (card: Card): LeanCard => {
  const steps = card.steps ?? [];
  return {
    number: card.number,
    title: card.title,
    column: card.column?.name ?? null,
    assignees: (card.assignees ?? []).map((assignee) => assignee.name),
    ...(steps.length > 0
      ? { steps: { done: steps.filter((step) => step.completed).length, total: steps.length } }
      : {}),
    ...(card.closed ? { closed: true as const } : {}),
  };
};

export const cardsJsonData = (cards: ReadonlyArray<Card>, full: boolean): unknown =>
  full ? cards : cards.map(leanCard);

/**
 * A comment as plain text, or as Markdown when it holds attachments: Fizzy's plain text
 * names an attachment but cannot be written back, the Markdown reference can.
 */
export const commentText = (comment: Comment): string => {
  const html = comment.body?.html;
  return html && hasAttachments(html)
    ? markdownishText(html)
    : escapeRemoteText(comment.body?.plain_text ?? "");
};

/**
 * The card as a reader needs it: one description, not the same text again as HTML. The
 * description is the Markdown `flow edit --desc` accepts back, so attachments appear as
 * `fizzy-attachment:` references instead of vanishing into their caption text.
 */
export const cardDetailJsonData = (
  result: { card: Card; comments: ReadonlyArray<Comment>; toggled: unknown },
  full: boolean,
): unknown => {
  if (full) return result;
  const { descriptionHtml, ...card } = result.card;
  return {
    ...result,
    card: { ...card, description: markdownishText(descriptionHtml || card.description || "") },
    comments: result.comments.map((comment) => {
      const text = commentText(comment);
      return { ...comment, body: text ? { plain_text: text } : {} };
    }),
  };
};
