import { useCallback, type KeyboardEvent, type ClipboardEvent } from 'react';
import {
  Slate,
  Editable,
  ReactEditor,
  type RenderElementProps,
  type RenderLeafProps,
} from 'slate-react';
import {
  Editor,
  Element as SlateElement,
  Node,
  Text,
  Transforms,
  type Descendant,
  type NodeEntry,
} from 'slate';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import type { CustomEditor } from './types';
import { Element, Leaf, MatrixClientContext } from './Elements';
import { handleEditorKeyDown } from './keyboard';
import { findUrls } from '@/util/findUrls';
import { withoutCode } from '@/util/withoutCode';
import { isFenceLineParagraph } from './toMarkdown';
import { isMobileDevice } from '@/util/desktop';
import { useSpellcheck } from './useSpellcheck';
import { useComposerMenu } from './useComposerMenu';

const TEXT_ASSIST = isMobileDevice();

/** Whether a top-level block is a typed ``` line, or lies between two of them */
function insideTypedFence(editor: CustomEditor, block: number): boolean {
  let open = false;
  for (const node of editor.children.slice(0, block + 1)) {
    if (!SlateElement.isElement(node) || !isFenceLineParagraph(node)) continue;
    if (node === editor.children[block]) return true;
    open = !open;
  }
  return open;
}

export interface RichComposerProps {
  editor: CustomEditor;
  value: Descendant[];
  onChange: (value: Descendant[]) => void;
  onSend: () => void;
  onEscape?: () => void;
  onSelectionChange?: () => void;
  onPaste?: (e: ClipboardEvent<HTMLDivElement>) => void;
  placeholder?: string;
  className?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  autoFocus?: boolean;
  readOnly?: boolean;
  client?: MatrixClient | null;
  ariaLabel?: string;
  autocompleteListId?: string;
  autocompleteOpen?: boolean;
  autocompleteActiveId?: string;
}

const renderElement = (props: RenderElementProps) => <Element {...props} />;
const renderLeaf = (props: RenderLeafProps) => <Leaf {...props} />;

export function RichComposer({
  editor,
  value,
  onChange,
  onSend,
  onEscape,
  onSelectionChange,
  onPaste,
  placeholder,
  className,
  onKeyDown: externalKeyDown,
  autoFocus,
  readOnly,
  client,
  ariaLabel,
  autocompleteListId,
  autocompleteOpen,
  autocompleteActiveId,
}: RichComposerProps) {
  const spell = useSpellcheck(editor, readOnly);
  const { onContextMenu, onMenuKey } = useComposerMenu(editor, spell, readOnly);
  const { decorate: spellDecorate, notifyChange } = spell;

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (externalKeyDown) {
        externalKeyDown(e);
        if (e.defaultPrevented) return;
      }

      if (onMenuKey(e)) return;

      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        onSend();
        return;
      }

      if (e.key === 'Escape' && onEscape) {
        e.preventDefault();
        onEscape();
        return;
      }

      if (handleEditorKeyDown(e, editor)) {
        e.preventDefault();
      }
    },
    [editor, onSend, onEscape, externalKeyDown, onMenuKey]
  );

  const decorate = useCallback(
    (entry: NodeEntry) => {
      const [node, path] = entry;
      if (!Text.isText(node) || node.code) return spellDecorate(entry);
      const parent = Node.parent(editor, path);
      if (
        SlateElement.isElement(parent) &&
        (parent.type === 'code-block' || parent.type === 'link')
      )
        return spellDecorate(entry);
      if (insideTypedFence(editor, path[0])) return spellDecorate(entry);
      return [
        ...findUrls(withoutCode(node.text)).map(({ start, end }) => ({
          anchor: { path, offset: start },
          focus: { path, offset: end },
          url: true,
        })),
        ...spellDecorate(entry),
      ];
    },
    [editor, spellDecorate]
  );

  const handleFocus = useCallback(() => {
    if (editor.selection) return;
    setTimeout(() => {
      if (editor.selection || !ReactEditor.isFocused(editor)) return;
      const domSelection = window.getSelection();
      const fromDom =
        // An empty selection throws, even with suppressThrow
        domSelection?.anchorNode &&
        ReactEditor.toSlateRange(editor, domSelection, { exactMatch: false, suppressThrow: true });
      Transforms.select(editor, fromDom ?? Editor.end(editor, []));
    });
  }, [editor]);

  const handleChange = useCallback(
    (newValue: Descendant[]) => {
      onChange(newValue);
      onSelectionChange?.();
      notifyChange();
    },
    [onChange, onSelectionChange, notifyChange]
  );

  return (
    <MatrixClientContext.Provider value={client ?? null}>
      <Slate editor={editor} initialValue={value} onValueChange={handleChange}>
        <Editable
          className={className}
          renderElement={renderElement}
          renderLeaf={renderLeaf}
          decorate={decorate}
          placeholder={placeholder}
          onKeyDown={handleKeyDown}
          onSelect={onSelectionChange}
          onFocus={handleFocus}
          onPaste={onPaste}
          onContextMenu={onContextMenu}
          autoFocus={autoFocus}
          readOnly={readOnly}
          // Phones get the normal keyboard (suggestions, autocorrect, capital letters);
          // on a computer a message is sent as typed, and misspelled words are underlined by
          // useSpellcheck instead of the webview (which would draw a second set of squiggles).
          spellCheck={TEXT_ASSIST}
          autoCorrect={TEXT_ASSIST ? 'on' : 'off'}
          autoCapitalize={TEXT_ASSIST ? 'sentences' : 'off'}
          aria-label={ariaLabel}
          role={autocompleteListId ? 'combobox' : 'textbox'}
          aria-autocomplete={autocompleteListId ? 'list' : undefined}
          aria-expanded={autocompleteListId ? autocompleteOpen : undefined}
          aria-controls={autocompleteListId}
          aria-activedescendant={
            autocompleteListId && autocompleteActiveId ? autocompleteActiveId : undefined
          }
        />
      </Slate>
    </MatrixClientContext.Provider>
  );
}
