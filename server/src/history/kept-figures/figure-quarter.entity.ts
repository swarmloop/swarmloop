import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** A count by raw key, added to key by key. */
type Counts = Record<string, number>;

/**
 * One UTC quarter hour of one split, added to by the writer of each figure. A viewer's local hour or day is the rows whose
 * start falls in it. A split with no value holds null for an id and '' for a text.
 */
@Entity('figure_quarters')
@Index('IDX_figure_quarters_at', ['at'])
@Index('IDX_figure_quarters_backlog_id', ['backlogId'])
@Index('IDX_figure_quarters_split', ['at', 'backlogId', 'milestoneId', 'step', 'runtime', 'model', 'effort'], {
  unique: true,
})
export class FigureQuarterEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  /** The ISO time of the start of the UTC quarter hour. */
  @Column({ type: 'text' })
  at!: string;

  @Column({ name: 'backlog_id', type: 'integer', nullable: true })
  backlogId!: number | null;

  @Column({ name: 'milestone_id', type: 'integer', nullable: true })
  milestoneId!: number | null;

  @Column({ type: 'text', default: '' })
  step!: string;

  @Column({ type: 'text', default: '' })
  runtime!: string;

  @Column({ type: 'text', default: '' })
  model!: string;

  @Column({ type: 'text', default: '' })
  effort!: string;

  /** The spend of the visits, pings and planner turns that finished in the quarter. */
  @Column({ type: 'double precision', default: 0 })
  usd!: number;

  @Column({ name: 'tokens_in', type: 'integer', default: 0 })
  tokensIn!: number;

  @Column({ name: 'tokens_out', type: 'integer', default: 0 })
  tokensOut!: number;

  /** The duration of the visits that finished in the quarter. */
  @Column({ name: 'agent_ms', type: 'integer', default: 0 })
  agentMs!: number;

  /** The active time those visits added to their runs. */
  @Column({ name: 'active_ms', type: 'integer', default: 0 })
  activeMs!: number;

  /** The visits that ran an agent and finished in the quarter, and the backlog planner's turns that named a model or spent. */
  @Column({ name: 'agent_visits', type: 'integer', default: 0 })
  agentVisits!: number;

  /** The duration of the visits that ran an agent and finished in the quarter. */
  @Column({ name: 'agent_ms_of_agents', type: 'integer', default: 0 })
  agentMsOfAgents!: number;

  /** The visits that finished in the quarter. */
  @Column({ type: 'integer', default: 0 })
  visits!: number;

  /** The runs that were done merged in the quarter. */
  @Column({ type: 'integer', default: 0 })
  merged!: number;

  /** The runs that ended closed in the quarter. */
  @Column({ type: 'integer', default: 0 })
  closed!: number;

  /** The runs that ended failed in the quarter. */
  @Column({ type: 'integer', default: 0 })
  failed!: number;

  /** The runs that ended done with no return, in the quarter. */
  @Column({ name: 'first_try', type: 'integer', default: 0 })
  firstTry!: number;

  /** The returns of the runs that merged, counted in the quarter they ended. */
  @Column({ name: 'caught_and_fixed', type: 'integer', default: 0 })
  caughtAndFixed!: number;

  /** The requirements met of the runs that merged in the quarter. */
  @Column({ name: 'requirements_met', type: 'integer', default: 0 })
  requirementsMet!: number;

  /** The requirements of the runs that merged in the quarter. */
  @Column({ name: 'requirements_total', type: 'integer', default: 0 })
  requirementsTotal!: number;

  /** The messages people wrote in the quarter. */
  @Column({ name: 'person_messages', type: 'integer', default: 0 })
  personMessages!: number;

  /** The visits that ended limited, by `<status>|<kill_reason>`. */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  limits!: Counts;

  /** The returns recorded in the quarter, by loop counter. */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  returns!: Counts;

  /** The returns by reason: `[counter, reason]` as JSON, and `[counter, reason, command]` for each failed command of a checks return. */
  @Column({ type: 'jsonb', default: () => `'{}'` })
  reasons!: Counts;

  /** The pipeline returns by `only`, `withChecks` and `job:<name>`. */
  @Column({ name: 'ci_returns', type: 'jsonb', default: () => `'{}'` })
  ciReturns!: Counts;
}
