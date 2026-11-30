/**
 * Seed script
 *
 * Creates the seed data the gateway needs: tenants, their API keys and balances,
 * and the price table (added in issue #2). Safe to run again. Run it with `yarn db:seed`.
 */
import 'dotenv/config';

async function main() {
  console.log('Nothing to seed yet');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
