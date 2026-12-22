import type { Card } from "../domain/models";
import { escapeRemoteText, hasAttachments, maskAttachments } from "./attachments";
import { hasRichMarkdown } from "./rich-text";

export interface ParsedTemplateDescription {
  /** The draft's leading `# <title>` line, which is never part of the description. */
  title?: string;
  cardDescription: string;
  /** True when the draft has a `## Tags` section, so its tags are the card's full tag set. */
  hasTagsSection: boolean;
  templateTags: ReadonlyArray<string>;
  templateSteps: FlowContentStep[];
}

export interface FlowContentStep {
  content: string;
  completed: boolean;
}

export interface StepUpdatePlan {
  stepId: string;
  input: {
    completed?: boolean;
    content?: string;
  };
}

export interface StandardizeCardContentPlan {
  description?: string;
  stepUpdates: StepUpdatePlan[];
  stepCreates: FlowContentStep[];
  result: {
    number: number;
    descriptionUpdated: boolean;
    stepsCreated: number;
    stepsUpdated: number;
    stepsCompleted: number;
  };
}

export const parseDoneWhen = (description: string): FlowContentStep[] =>
  parseMarkdownTaskList(description)
    .concat(parseHtmlTaskList(description))
    .filter(
      (step, index, array) => array.findIndex((next) => next.content === step.content) === index,
    );

export const normalizeStepContent = (value: string): string => {
  return decodeTextEntities(
    value
      .replace(/\]\\(?=[(:])/g, "]")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/_([^_]+)_/g, "$1")
      .trim(),
  );
};

const stripTaskListHtmlText = (value: string): string =>
  value
    .replace(/<img\b[^>]*\balt=(?:"([^"]*)"|'([^']*)')/gi, (_, d1, d2) => d1 ?? d2 ?? "")
    .replace(/<img\b[^>]*>/gi, "")
    .replace(/<input[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "");

export const parseTemplateDescription = (description: string): ParsedTemplateDescription => {
  const lines = description.split(/\r?\n/);
  const cardLines: string[] = [];
  const tagLines: string[] = [];
  const templateLines: string[] = [];
  let section: "card" | "tags" | "steps" = "card";
  let sawTags = false;
  let sawTemplate = false;
  let fence: string | undefined;

  for (const line of lines) {
    // A heading inside a code block is code; splitting there would tear the block open.
    const run = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line);
    const inFence = fence !== undefined || run !== null;
    if (fence === undefined) fence = run?.[1];
    else if (run?.[1]!.startsWith(fence) && run[2]!.trim() === "") fence = undefined;
    if (inFence) {
      (section === "steps" ? templateLines : cardLines).push(line);
      if (section === "tags") section = "card";
      continue;
    }

    if (/^##\s+Tags\s*$/i.test(line)) {
      section = "tags";
      sawTags = true;
      continue;
    }

    if (/^##\s+Steps\s*$/i.test(line)) {
      section = "steps";
      sawTemplate = true;
      continue;
    }

    // The tag list ends at the next heading, or at the first line that is not a tag: an
    // edit draft puts the description right after `## Tags`, and a description that
    // starts with a paragraph must not be swallowed as tags.
    if (
      (section !== "card" && /^##\s+/.test(line)) ||
      (section === "tags" && line.trim() !== "" && parseTemplateTags(line).length === 0)
    ) {
      section = "card";
    }

    if (section === "steps") {
      templateLines.push(line);
    } else if (section === "tags") {
      tagLines.push(line);
    } else {
      cardLines.push(line);
    }
  }

  if (!sawTemplate && !sawTags) {
    return {
      cardDescription: description,
      hasTagsSection: false,
      templateTags: [],
      templateSteps: [],
    };
  }

  const firstLine = cardLines.findIndex((line) => line.trim() !== "");
  const titleMatch = firstLine === -1 ? null : /^#\s+(.+)$/.exec(cardLines[firstLine]!.trim());
  if (titleMatch) cardLines.splice(0, firstLine + 1);

  return {
    ...(titleMatch ? { title: titleMatch[1]!.trim() } : {}),
    cardDescription: cardLines
      .join("\n")
      .replace(/^\s*\n/, "")
      .trimEnd(),
    hasTagsSection: sawTags,
    templateTags: parseTemplateTags(tagLines.join("\n")),
    templateSteps: parseDoneWhen(templateLines.join("\n")),
  };
};

const parseTemplateTags = (value: string): ReadonlyArray<string> => {
  const tags = value
    .split(/\r?\n|,/)
    .map((line) => line.trim().replace(/^[-*]\s+/, ""))
    .filter((line) => /^[a-z_]+:[^\s]+$/i.test(line));
  return Array.from(new Set(tags.map((tag) => tag.toLowerCase())));
};

type DescriptionSections = Record<string, string[]>;

const PRE_BLOCK = /<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi;

// A code block keeps its lines and indentation as a fenced block. Flattened to plain
// text, a line starting with `-` or `#` would come back as a list or a heading.
const maskCodeBlocks = (html: string): { html: string; restore: (text: string) => string } => {
  const blocks: string[] = [];
  const mark = crypto.randomUUID();
  const masked = html.replace(PRE_BLOCK, (_, attributes: string, inner: string) => {
    const language =
      /\blanguage-([\w+#.-]+)/.exec(inner.match(/^\s*<code\b[^>]*>/i)?.[0] ?? "")?.[1] ??
      /\bdata-language="([\w+#.-]+)"/.exec(attributes)?.[1] ??
      "";
    const code = decodeTextEntities(
      inner
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/\n$/, ""),
    );
    const fence = "`".repeat(
      Math.max(3, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)),
    );
    blocks.push(`${fence}${language}\n${code}\n${fence}`);
    return `\n${mark}:${blocks.length - 1};\n`;
  });
  return {
    html: masked,
    restore: (text) =>
      // Always on lines of its own: after a list bullet or heading marker the fence would
      // not hold, and the code in it would be read as Markdown.
      text.replace(
        new RegExp(`(^|\\n)?[ \\t]*${mark}:(\\d+);[ \\t]*(?=(\\n|$)?)`, "g"),
        (_, start: string | undefined, index: string, end: string | undefined) =>
          `${start ?? "\n"}${blocks[Number(index)]!}${end === undefined ? "\n" : ""}`,
      ),
  };
};

/**
 * Rich-text HTML as Markdown that `flow edit --desc` accepts back: attachments come out
 * as `fizzy-attachment:` references, code blocks as fenced blocks, and everything else as
 * text that cannot turn into a link or an image.
 */
export const markdownishText = (value: string): string => {
  const code = maskCodeBlocks(value);
  const attachments = maskAttachments(code.html);
  return code.restore(attachments.restore(plainMarkdownText(attachments.html)));
};

const plainMarkdownText = (value: string): string =>
  escapeRemoteText(
    decodeTextEntities(
      value
        .replace(/<\/li>\s+(?=<li\b)/gi, "</li>")
        .replace(
          /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi,
          (_, text: string) => `\n## ${stripTaskListHtmlText(text).trim()}\n`,
        )
        .replace(
          /<li[^>]*>([\s\S]*?)<\/li>/gi,
          (_, text: string) => `\n- ${stripTaskListHtmlText(text).trim()}`,
        )
        .replace(
          /<p[^>]*>([\s\S]*?)<\/p>/gi,
          (_, text: string) => `\n${stripTaskListHtmlText(text).trim()}\n`,
        )
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]*>/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    ),
  );

const parseDescriptionSections = (value: string): DescriptionSections => {
  const sections: DescriptionSections = {};
  let current = "root";
  for (const rawLine of value.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading?.[1]) {
      current = normalizeHeading(heading[1]);
      sections[current] ||= [];
      continue;
    }
    sections[current] ||= [];
    sections[current]!.push(line);
  }
  return sections;
};

const normalizeHeading = (value: string): string =>
  normalizeStepContent(value)
    .toLowerCase()
    .replace(/[：:]+$/, "")
    .trim();

const firstSection = (sections: DescriptionSections, names: ReadonlyArray<string>): string => {
  for (const name of names) {
    const lines = sections[name];
    if (!lines) continue;
    const text = cleanSectionLines(lines).join("\n").trim();
    if (text) return text;
  }
  return "";
};

const cleanSectionLines = (lines: ReadonlyArray<string>): string[] =>
  lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.replace(/^[-*]\s+/, "- "));

const buildStandardDescription = (card: Card, sections: DescriptionSections): string => {
  const labels = { goal: "Goal", files: "Files", verification: "Verification", notes: "Notes" };
  const goal = firstSection(sections, ["goal", "目标"]) || card.title;
  const inputsNeeded = mergeUniqueLines(
    firstSection(sections, ["inputs needed", "输入需求"])
      .split(/\r?\n/)
      .concat(legacyInputsFromTags(card.tags || [])),
  );
  const suggestedSkills = mergeUniqueLines(
    firstSection(sections, ["suggested skills", "推荐技能"])
      .split(/\r?\n/)
      .concat(legacySkillsFromTags(card.tags || [])),
  );
  const files = firstSection(sections, ["files", "文件"]);
  const verification = mergeUniqueLines(
    firstSection(sections, ["verification", "验证"])
      .split(/\r?\n/)
      .concat(extractVerificationLines(firstSection(sections, ["done when", "完成条件"]))),
  );
  const notes = firstSection(sections, ["notes", "备注"]);

  const parts = [`## ${labels.goal}`, "", goal.trim()];
  if (inputsNeeded.length > 0) parts.push("", "## Inputs Needed", "", ...inputsNeeded);
  if (suggestedSkills.length > 0) parts.push("", "## Suggested Skills", "", ...suggestedSkills);
  if (files) parts.push("", `## ${labels.files}`, "", files);
  if (verification.length > 0) parts.push("", `## ${labels.verification}`, "", ...verification);
  if (notes) parts.push("", `## ${labels.notes}`, "", notes);
  return parts.join("\n").trim();
};

const legacyInputsFromTags = (tags: ReadonlyArray<string>): string[] =>
  tags
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag.startsWith("api_status:"))
    .map((tag) => `- API status: ${tag.slice("api_status:".length).replace(/[-_]/g, " ")}`);

const legacySkillsFromTags = (tags: ReadonlyArray<string>): string[] =>
  tags
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => tag.startsWith("skill:"))
    .map((tag) => `- ${tag.slice("skill:".length)}`)
    .filter((skill) => skill.length > 2);

const mergeUniqueLines = (lines: ReadonlyArray<string>): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || seen.has(line)) continue;
    seen.add(line);
    result.push(line.startsWith("-") ? line : `- ${line}`);
  }
  return result;
};

const extractVerificationLines = (doneWhen: string): string[] =>
  doneWhen
    .split(/\r?\n/)
    .map((line) => normalizeStepContent(line.replace(/^[-*]\s+(\[[ xX]\]\s*)?/, "")))
    .filter((line) =>
      /\b(pnpm|bun|test|check|build|screenshot|compare|lint|typecheck)\b/i.test(line),
    )
    .map((line) => `- ${line}`);

const extractStandardizeSteps = (
  source: string,
  sections: DescriptionSections,
): FlowContentStep[] => {
  const doneWhen = firstSection(sections, ["done when", "完成条件"]);
  const parsed = parseDoneWhen(source).concat(parseLooseStepLines(doneWhen));
  const seen = new Set<string>();
  return parsed.filter((step) => {
    const content = normalizeStepContent(step.content);
    if (!content || seen.has(content)) return false;
    seen.add(content);
    step.content = content;
    return true;
  });
};

const parseLooseStepLines = (value: string): FlowContentStep[] =>
  value.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^\s*[-*]\s+(?:\[([ xX])]\s*)?(.+)$/);
    if (!match?.[2]) return [];
    return [
      { content: normalizeStepContent(match[2]), completed: match[1]?.toLowerCase() === "x" },
    ];
  });

const normalizeComparableDescription = (value: string): string =>
  markdownishText(value).replace(/\s+/g, " ").trim();

const parseMarkdownTaskList = (description: string): FlowContentStep[] =>
  description.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^\s*-\s*\[([ xX])]\s*(.+)$/);
    if (!match) return [];
    const content = normalizeStepContent(match[2]!.trim());
    if (!content) return [];
    return [{ content, completed: match[1]!.toLowerCase() === "x" }];
  });

const parseHtmlTaskList = (description: string): FlowContentStep[] => {
  const matches = description.matchAll(
    /<li[^>]*class=["'][^"']*task-list-item[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi,
  );

  const steps: FlowContentStep[] = [];
  for (const match of matches) {
    const html = match[1] || "";
    const completed = /<input[^>]*\bchecked\b[^>]*>/i.test(html);
    const text = normalizeStepContent(stripTaskListHtmlText(html));
    if (!text) continue;
    steps.push({ content: text, completed });
  }

  return steps;
};

const htmlEntityMap: Record<string, string> = {
  apos: "'",
  amp: "&",
  copy: "©",
  gt: ">",
  lt: "<",
  ldquo: "“",
  rdquo: "”",
  reg: "®",
  quot: '"',
  nbsp: " ",
  trade: "™",
  hellip: "…",
  ndash: "–",
  mdash: "—",
};

const decodeTextEntities = (value: string): string =>
  value
    .replace(/&([a-zA-Z]+);/g, (match, name) => {
      if (!name) return match;
      const entity =
        name in htmlEntityMap ? htmlEntityMap[name as keyof typeof htmlEntityMap] : undefined;
      return entity ?? match;
    })
    .replace(/&#x([0-9A-Fa-f]+);/g, (match, hexCode: string | undefined) => {
      if (!hexCode) return match;
      const code = Number.parseInt(hexCode, 16);
      if (Number.isNaN(code)) return match;
      return String.fromCodePoint(code);
    })
    .replace(/&#(\d+);/g, (match, decimal: string | undefined) => {
      if (!decimal) return match;
      const code = Number.parseInt(decimal, 10);
      if (Number.isNaN(code)) return match;
      return String.fromCodePoint(code);
    });

export const convertDescription = (input: string): string => {
  const standard = extractStandardFrontmatter(input);
  if (standard) {
    return renderFizzyDescription(standard.frontmatter, standard.body);
  }

  const hidden = extractHiddenFrontmatter(input);
  if (hidden) {
    return renderFizzyDescription(hidden.frontmatter, hidden.body);
  }

  if (looksLikeMarkdownDescription(input)) {
    return Bun.markdown.html(input).trim();
  }

  return input;
};

const looksLikeMarkdownDescription = (input: string): boolean =>
  /^#{1,6}\s+\S/m.test(input) || /^\s*[-*]\s+\S/m.test(input) || hasRichMarkdown(input);

const extractStandardFrontmatter = (
  input: string,
): { frontmatter: string; body: string } | undefined => {
  if (!input.startsWith("---\n") && !input.startsWith("---\r\n")) {
    return undefined;
  }

  const closeMatch = input.slice(4).match(/\r?\n---(?:\r?\n|$)/);
  if (!closeMatch || closeMatch.index === undefined) {
    return undefined;
  }

  const closeIndex = closeMatch.index + 4;
  const frontmatter = input.slice(4, closeIndex).trim();
  const body = input.slice(closeIndex + closeMatch[0].length).replace(/^\r?\n/, "");
  return { frontmatter, body };
};

const extractHiddenFrontmatter = (
  input: string,
): { frontmatter: string; body: string } | undefined => {
  const trimmed = input.trimStart();
  if (!trimmed.startsWith("<!--")) {
    return undefined;
  }

  const end = trimmed.indexOf("-->");
  if (end === -1) {
    return undefined;
  }

  const frontmatter = trimmed.slice(4, end).trim();
  const body = trimmed.slice(end + 3).replace(/^\r?\n/, "");
  return { frontmatter, body };
};

const renderFizzyDescription = (frontmatter: string, body: string): string => {
  const html = Bun.markdown.html(body).trim();
  if (!frontmatter) {
    return html;
  }

  return `<!--\n${frontmatter}\n-->\n${html}`;
};

export interface StepSyncPlan {
  updates: StepUpdatePlan[];
  creates: FlowContentStep[];
  deletes: string[];
}

/**
 * Brings a card's steps in line with a draft's `## Steps` list. A step is recognised by
 * its text, not its position, so removing or inserting one never moves a tick onto a
 * different step. A matched step stays ticked even when the draft shows it open (drafts
 * go stale; `flow show --uncheck` is how a step is reopened); `[x]` in the draft ticks it.
 * Steps left unmatched on both sides are paired in order as renames and take the draft's
 * state, the rest are created or deleted.
 */
export const planStepSync = (
  existing: ReadonlyArray<{ id?: string; content: string; completed?: boolean }>,
  wanted: ReadonlyArray<FlowContentStep>,
): StepSyncPlan => {
  const plan: StepSyncPlan = { updates: [], creates: [], deletes: [] };
  const free = existing.map((step) => ({ step, key: normalizeStepContent(step.content) }));
  const unmatched: FlowContentStep[] = [];
  for (const next of wanted) {
    const index = free.findIndex((candidate) => candidate.key === next.content);
    if (index === -1) {
      unmatched.push(next);
      continue;
    }
    const [{ step }] = free.splice(index, 1) as [(typeof free)[number]];
    if (step.id && next.completed && !step.completed) {
      plan.updates.push({ stepId: step.id, input: { completed: true } });
    }
  }
  const renamable = free.map(({ step }) => step).filter((step) => step.id);
  unmatched.forEach((next, index) => {
    const step = renamable[index];
    if (!step) {
      plan.creates.push(next);
      return;
    }
    plan.updates.push({
      stepId: step.id!,
      input: { content: next.content, completed: next.completed },
    });
  });
  plan.deletes = renamable.slice(unmatched.length).map((step) => step.id!);
  return plan;
};

export const planStepsFromDescription = (
  card: Pick<Card, "description" | "descriptionHtml" | "steps">,
): FlowContentStep[] => {
  const existing = new Set((card.steps || []).map((step) => step.content));
  const parsed = parseDoneWhen(card.descriptionHtml || card.description || "");
  const unique = new Set<string>();
  return parsed.filter((step) => {
    if (existing.has(step.content) || unique.has(step.content)) {
      return false;
    }
    unique.add(step.content);
    return true;
  });
};

export const planStandardizeCardContent = (card: Card): StandardizeCardContentPlan => {
  const source = card.descriptionHtml || card.description || "";
  const plain = markdownishText(source);
  const sections = parseDescriptionSections(plain);
  const nextMarkdown = buildStandardDescription(card, sections);
  const nextDescription = convertDescription(nextMarkdown);
  const currentDescription = card.descriptionHtml || card.description || "";
  // Standardizing rebuilds the description from a few known sections. A description that
  // holds attachments is left as it is: rebuilding it would drop them.
  const descriptionUpdated =
    !hasAttachments(currentDescription) &&
    normalizeComparableDescription(nextDescription) !==
      normalizeComparableDescription(currentDescription);

  const existingSteps = card.steps || [];
  const existingByContent = new Map<
    string,
    { content: string; completed?: boolean; id?: string }
  >();
  for (const step of existingSteps) {
    existingByContent.set(normalizeStepContent(step.content), step);
  }

  const oldStepCandidates =
    existingSteps.length > 0 ? [] : extractStandardizeSteps(source, sections);
  let stepsUpdated = 0;
  let stepsCompleted = 0;
  const stepUpdates: StepUpdatePlan[] = [];

  for (const step of existingSteps) {
    const normalized = normalizeStepContent(step.content);
    const needsContentUpdate = Boolean(step.id) && normalized !== step.content;
    const needsCompletion = Boolean(step.id) && Boolean(card.closed) && !step.completed;
    if (!step.id || (!needsContentUpdate && !needsCompletion)) continue;

    stepUpdates.push({
      stepId: step.id,
      input: {
        ...(needsContentUpdate ? { content: normalized } : {}),
        ...(needsCompletion ? { completed: true } : {}),
      },
    });
    if (needsContentUpdate) stepsUpdated += 1;
    if (needsCompletion) stepsCompleted += 1;
  }

  const stepCreates: FlowContentStep[] = [];
  for (const candidate of oldStepCandidates) {
    const content = normalizeStepContent(candidate.content);
    if (!content || existingByContent.has(content)) continue;
    stepCreates.push({
      content,
      completed: Boolean(card.closed) || candidate.completed,
    });
    existingByContent.set(content, {
      content,
      completed: Boolean(card.closed) || candidate.completed,
    });
  }

  return {
    description: descriptionUpdated ? nextDescription : undefined,
    stepUpdates,
    stepCreates,
    result: {
      number: card.number,
      descriptionUpdated,
      stepsCreated: stepCreates.length,
      stepsUpdated,
      stepsCompleted,
    },
  };
};
