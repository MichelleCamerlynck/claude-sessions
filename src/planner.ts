import * as vscode from 'vscode';
import type { Milestone, Topic, TopicSummary } from './topics';

const DAY_PLANNER = 'chelle.day-planner';
const PLANNER_VIEW = 'dayPlanner.planner';

export class Planner {
  available(): boolean {
    return vscode.extensions.getExtension(DAY_PLANNER) !== undefined;
  }

  private async run<T>(command: string, args?: unknown): Promise<T | undefined> {
    if (!this.available()) return undefined;
    try {
      return await vscode.commands.executeCommand<T>(command, args);
    } catch {
      return undefined;
    }
  }

  async topics(): Promise<TopicSummary[] | undefined> {
    const topics = await this.run<TopicSummary[]>('dayPlanner.topics');
    return Array.isArray(topics) ? topics : undefined;
  }

  async topic(topicId: string): Promise<Topic | undefined> {
    const topic = await this.run<Topic>('dayPlanner.topic', { topicId });
    return topic && Array.isArray(topic.entries) ? topic : undefined;
  }

  async createTopic(name: string): Promise<string | undefined> {
    const created = await this.run<{ id?: string }>('dayPlanner.createTopic', { name });
    return typeof created?.id === 'string' ? created.id : undefined;
  }

  async updateTopic(topicId: string, changes: { name?: string; link?: string; orchaSlug?: string }): Promise<boolean> {
    return (await this.run<boolean>('dayPlanner.updateTopic', { topicId, ...changes })) === true;
  }

  async addEntries(topicId: string, sessionId: string, milestones: readonly Milestone[]): Promise<number | undefined> {
    const at = new Date().toISOString();
    const entries = milestones.map((milestone) => ({ ...milestone, source: 'auto', sessionId, at }));
    const added = await this.run<number>('dayPlanner.addTopicEntries', { topicId, entries });
    return typeof added === 'number' ? added : undefined;
  }

  async reveal(): Promise<void> {
    await this.run(`${PLANNER_VIEW}.focus`);
  }
}
