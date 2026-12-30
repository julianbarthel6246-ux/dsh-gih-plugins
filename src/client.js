/**
 * DSH Dual-Face Client Entry (`exports["./client"]`).
 * Registers a lightweight GIH-DSH Inspector tab in DSH DevTools (`devtools.bottom.tab`)
 * displaying live capability stats, active tools, topology nodes, blackboard, and guard status.
 */

export const name = 'gih-dsh-client';

export function buildInspectorViewModel(runtimeSnapshot = {}) {
  const {
    totalCapabilities = 0,
    domainCount = 0,
    knowledgeEntries = 0,
    disciplineCount = 9,
    skillsCount = 0,
    activeTools = [],
    ephemeralTools = [],
    nodeCount = 0,
    blackboardCount = 0,
    ledgerEvents = 0,
    guard = {},
  } = runtimeSnapshot;

  return {
    tabId: 'gih-dsh-inspector',
    title: 'GIH-DSH Open World',
    sections: [
      {
        id: 'capabilities',
        label: 'Open Capability Space',
        summary: `${totalCapabilities} capabilities across ${domainCount} domains`,
      },
      {
        id: 'topology',
        label: 'Active Organization',
        activeTools,
        ephemeralTools,
        nodeCount,
        blackboardCount,
      },
      {
        id: 'knowledge',
        label: 'Organization Knowledge',
        summary: `${knowledgeEntries} entries across ${disciplineCount} disciplines (${skillsCount} skills)`,
      },
      {
        id: 'guard',
        label: 'Guard & Budget',
        status: guard,
        ledgerEvents,
      },
    ],
  };
}

export function apply(ctx) {
  if (ctx?.slots?.inject) {
    return ctx.slots.inject('devtools.bottom.tab', {
      id: 'gih-dsh-inspector',
      title: 'GIH-DSH',
      render: (props) => buildInspectorViewModel(props?.runtimeSnapshot),
    });
  }
  return () => {};
}
