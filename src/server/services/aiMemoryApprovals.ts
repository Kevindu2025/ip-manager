import { v4 as uuidv4 } from 'uuid';

/** Personal-wiki writes proposed by the model, waiting for a human OK in the chat. */
export interface MemoryProposal {
  id: string;
  owner: string;
  title: string;
  content: string;
  createdAt: number;
}

const proposals = new Map<string, MemoryProposal>();

export function createMemoryProposal(owner: string, title: string, content: string): MemoryProposal {
  const item: MemoryProposal = {
    id: uuidv4(),
    owner,
    title: String(title || '').slice(0, 200),
    content: String(content || ''),
    createdAt: Date.now(),
  };
  proposals.set(item.id, item);
  return item;
}

export function listMemoryProposals(owner: string): MemoryProposal[] {
  return [...proposals.values()].filter((p) => p.owner === owner && Date.now() - p.createdAt < 30 * 60 * 1000);
}

export function takeMemoryProposal(id: string, owner: string): MemoryProposal | null {
  const item = proposals.get(id);
  if (!item || item.owner !== owner) return null;
  proposals.delete(id);
  return item;
}
