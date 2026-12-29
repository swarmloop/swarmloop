import { BranchCheckout } from '../steps/shared/git-work/branch-checkout';
import { CheckoutService } from '../steps/shared/git-work/checkout.service';
import { GitRefusal } from '../steps/shared/git-work/git-refusal';
import { RepositoryAccess } from '../steps/shared/git-work/repository-access';
import { GitRulesWriter } from '../steps/shared/git-work/git-rules-writer';
import { RepositoryHost } from '../steps/shared/git-work/repository-host';
import { RepositoryOrigins } from '../steps/shared/git-work/repository-origins';
import { RebasedPublisher } from '../steps/shared/publishing/rebased-publisher';

/** The providers of the git work of a run: the refusal of a push, the publisher, the origins and hosts of the repositories, the checkouts, the git rules and the access reader. */
export const gitWorkProviders = [
  GitRefusal,
  RebasedPublisher,
  RepositoryOrigins,
  RepositoryHost,
  CheckoutService,
  BranchCheckout,
  GitRulesWriter,
  RepositoryAccess,
];
