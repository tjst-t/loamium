import { Service, type Context } from 'cordis'
import { CAPABILITIES, grantsInMode, type Capability } from '@loamium/shared'
import { loadPrivacy } from '../agent-privacy'
import { runAsAgent } from '../agent-scope'
import { CapabilityError, ModeError } from '../errors'
import type { AgentTool, HelpTopic } from '../feature'
import { completeNotePaths, explainFailure, notesIn } from '../tool-notes'

/**
 * エージェント操作ツールと help 知識ベースのレジストリ。
 * 登録は `defineFeature` 経由でのみ行う (機能とツールが乖離しないようにするため)。
 */
export class ToolsService extends Service {
  static readonly inject = ['vault']
  private toolMap = new Map<string, AgentTool>()
  /** ツールを登録した機能の文脈。その機能が `inject` したサービスは、ここからしか触れない */
  private owners = new Map<string, Context>()
  private helpMap = new Map<string, HelpTopic>()
  /** 登録されている機能の名前。UI 側の有効・無効判定に使う (/api/features) */
  private featureNames = new Set<string>()

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  registerFeature(name: string): void {
    this.featureNames.add(name)
  }

  features(): string[] {
    return [...this.featureNames].sort()
  }

  registerTool(tool: AgentTool, owner: Context): void {
    if (this.toolMap.has(tool.name)) throw new Error(`ツール名が重複しています: ${tool.name}`)
    this.toolMap.set(tool.name, tool)
    this.owners.set(tool.name, owner)
  }

  registerHelp(topic: HelpTopic): void {
    this.helpMap.set(topic.name, topic)
  }

  /** ケーパビリティで絞ったツール一覧 (ADR-0015)。granted 省略時は全部 */
  list(granted?: readonly string[]): AgentTool[] {
    const all = [...this.toolMap.values()]
    return granted === undefined ? all : all.filter((t) => t.always === true || granted.includes(t.capability))
  }

  /** 付けた権限のうち、サーバーのモードで実際に使えるもの */
  effective(granted: readonly Capability[]): Capability[] {
    return grantsInMode(granted, this.ctx.vault.config.mode)
  }

  get(name: string): AgentTool | undefined {
    return this.toolMap.get(name)
  }

  helpTopics(): HelpTopic[] {
    return [...this.helpMap.values()]
  }

  help(name: string): HelpTopic | undefined {
    return this.helpMap.get(name)
  }

  /**
   * 権限を確かめて実行する。**エージェントの実行は必ずここを通す。**
   * 見せない場所 (ADR-0018) と書ける場所の制限は、実行の間ずっと vault 側で効く (`agent-scope.ts`)
   */
  async invoke(name: string, args: Record<string, unknown>, given: readonly Capability[]): Promise<unknown> {
    const tool = this.toolMap.get(name)
    if (!tool) throw new Error(`未知のツール: ${name}`)
    const granted = this.effective(given)
    if (tool.always !== true && !granted.includes(tool.capability)) {
      const label = CAPABILITIES.find((item) => item.id === tool.capability)?.label ?? tool.capability
      await this.ctx.vault.refuse(name, '', given.includes(tool.capability)
        ? new ModeError(`サーバーのモード (LOAMIUM_MODE=${this.ctx.vault.config.mode}) では使えません: ${name}`)
        : new CapabilityError(`権限がありません: ${name} には「${label}」(${tool.capability}) が要ります`))
    }
    // 呼んだ側 (`this.ctx`) ではなく、登録した機能の文脈で動かす。どこから呼んでも同じに動く
    const owner = this.owners.get(name) ?? this.ctx
    return runAsAgent(granted, await loadPrivacy(this.ctx.vault.config.root), async () => {
      const vault = this.ctx.vault
      const given_ = await completeNotePaths(vault, tool, args)
      try {
        return await tool.run(owner, given_)
      } catch (error: unknown) {
        // 名前の一覧は、読む権限があるときだけ見せる
        throw await explainFailure(vault, error, granted.includes('read') ? notesIn(tool, given_) : [])
      }
    })
  }
}
