import React, { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { TOPIC_CONTACT_ROLES, type TopicContact } from '@shared/api.interface';

const CUSTOM_ROLE_VALUE = '__CUSTOM__';

export function contactRoleBadgeClass(role: string): string {
  if (role === '前端') return 'border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]';
  if (role === '后端') return 'border-[#C7D2FE] bg-[#EEF2FF] text-[#4338CA]';
  if (role === '教研') return 'border-[#A7F3D0] bg-[#ECFDF5] text-[#059669]';
  if (role === 'UI') return 'border-[#DDD6FE] bg-[#F5F3FF] text-[#6D28D9]';
  if (role === '产品') return 'border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]';
  if (role === '投放') return 'border-[#FECDD3] bg-[#FFF1F2] text-[#BE123C]';
  return 'border-[#E2E8F0] bg-[#F1F5F9] text-[#475569]';
}

export function mergePendingContact(
  contacts: TopicContact[],
  pending: TopicContact | null | undefined,
): TopicContact[] {
  const result: TopicContact[] = [];
  const seen = new Set<string>();
  const appendIfValid = (c: TopicContact | null | undefined) => {
    if (!c) return;
    const role: string = c.role.trim();
    const name: string = c.name.trim();
    if (!role || !name) return;
    const key = `${role}|${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    result.push({ role: role.slice(0, 32), name: name.slice(0, 64) });
  };
  for (const c of contacts) appendIfValid(c);
  appendIfValid(pending);
  return result;
}

interface TopicContactsEditorProps {
  contacts: TopicContact[];
  onChange: (next: TopicContact[]) => void;
  pendingRef?: React.MutableRefObject<TopicContact | null>;
}

export default function TopicContactsEditor({
  contacts,
  onChange,
  pendingRef,
}: TopicContactsEditorProps) {
  const [roleChoice, setRoleChoice] = useState<string>(TOPIC_CONTACT_ROLES[0]);
  const [customRole, setCustomRole] = useState<string>('');
  const [contactName, setContactName] = useState<string>('');

  const effectiveRole: string =
    roleChoice === CUSTOM_ROLE_VALUE ? customRole.trim() : roleChoice;

  useEffect(() => {
    if (!pendingRef) return;
    const cleanName: string = contactName.trim();
    const cleanRole: string = effectiveRole.trim();
    pendingRef.current =
      cleanName && cleanRole ? { role: cleanRole, name: cleanName } : null;
  }, [pendingRef, effectiveRole, contactName]);

  const handleAddContact = () => {
    const cleanName: string = contactName.trim();
    const cleanRole: string = effectiveRole.trim();
    if (!cleanName || !cleanRole) return;
    const next: TopicContact[] = mergePendingContact(contacts, {
      role: cleanRole,
      name: cleanName,
    });
    onChange(next);
    setContactName('');
    if (pendingRef) pendingRef.current = null;
  };

  const handleRemove = (idx: number) => {
    onChange(contacts.filter((_: TopicContact, i: number) => i !== idx));
  };

  return (
    <div className="space-y-2">
      {contacts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {contacts.map((c: TopicContact, idx: number) => (
            <span
              key={`${c.role}-${c.name}-${idx}`}
              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${contactRoleBadgeClass(c.role)}`}
            >
              <span className="opacity-80">{c.role}</span>
              <span>·</span>
              <span>{c.name}</span>
              <button
                type="button"
                aria-label={`移除 ${c.role} ${c.name}`}
                onClick={() => handleRemove(idx)}
                className="ml-0.5 cursor-pointer rounded p-0.5 opacity-70 hover:opacity-100"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="选择沟通人职责"
          value={roleChoice}
          onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setRoleChoice(e.target.value)}
          className="h-7 rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
        >
          {TOPIC_CONTACT_ROLES.map((r: string) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
          <option value={CUSTOM_ROLE_VALUE}>其他</option>
        </select>

        {roleChoice === CUSTOM_ROLE_VALUE ? (
          <input
            type="text"
            maxLength={32}
            value={customRole}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setCustomRole(e.target.value)}
            placeholder="自定义职责"
            className="h-7 w-24 rounded-md border border-[#CBD5E1] bg-white px-2 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
          />
        ) : null}

        <input
          type="text"
          maxLength={64}
          value={contactName}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => setContactName(e.target.value)}
          onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAddContact();
            }
          }}
          placeholder="沟通人姓名（回车添加）"
          className="h-7 min-w-[140px] flex-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs text-[#1E293B] outline-none focus:border-[#2563EB]"
        />

        <button
          type="button"
          disabled={!contactName.trim() || !effectiveRole.trim()}
          onClick={handleAddContact}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 text-xs font-medium text-[#1E293B] hover:bg-[#F1F5F9] disabled:opacity-45"
        >
          <Plus className="h-3 w-3" />
          添加
        </button>
      </div>
    </div>
  );
}
