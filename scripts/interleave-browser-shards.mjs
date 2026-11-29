// Neighbouring tests often visit every resort using the same costly scenario.
// Give each runner a slice of each scenario family in discovery order.
export default class InterleaveBrowserShards {
  preprocess({ config, suite, testRun }) {
    if (!config.shard) return;
    const tests = suite.allTests();
    // Let Playwright keep serial suites and project dependencies together.
    if (config.projects.some(project => project.dependencies.length || project.teardown)
        || tests.some(test => testRun.mode(test.parent) !== 'parallel')) return;

    const { current, total } = config.shard;
    testRun.skipSharding();
    tests.forEach((test, index) => {
      if (index % total !== current - 1) testRun.exclude(test);
    });
  }
}
