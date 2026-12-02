export const SECTOR_OVERVIEWS = Object.freeze({
  'Fintech': 'Financial technology applies software and digital networks to payments, lending, banking, insurance, and financial operations. Transactions often involve regulated platforms, payments infrastructure, and software providers, with disclosure shaped by licensing and data rules.',
  'AI & Data Infrastructure': 'This sector provides the computing capacity, data systems, and software used to build and operate artificial intelligence. Transactions often center on infrastructure assets, specialist software, and access to computing resources, while technical performance and customer concentration can be difficult to assess from public disclosures.',
  'Defence & Aerospace': 'This sector develops equipment, software, and services for defence, aviation, and space applications. Transactions can involve specialist manufacturers, component suppliers, and technology providers, with procurement rules, export controls, and classified programs shaping what is disclosed.',
  'Climate Infrastructure': 'Climate infrastructure includes physical assets and technologies that support lower-emission energy, transport, industry, and resource use. Transactions can combine project finance, asset ownership, and technology investment, while permitting, offtake arrangements, and operating performance shape disclosure.',
  'Logistics & Supply Chain': 'This sector moves, stores, and coordinates goods across supply networks. Transactions often involve transport operators, logistics software, warehousing, and specialist service providers, with contract terms and asset utilization affecting how performance is reported.',
  'Healthcare IT': 'Healthcare IT provides digital tools for clinical care, administration, health data, and connections between patients and providers. Transactions often involve software vendors and service platforms, while privacy rules, clinical integration, and reimbursement arrangements shape public information.',
  'Education Tech': 'Education technology provides digital products and services for teaching, learning, assessment, and education administration. Transactions often involve software platforms and content providers, while procurement cycles, learner outcomes, and institutional contracts can limit comparable disclosure.',
  'Robotics': 'Robotics combines machines, control systems, and software to automate physical tasks. Transactions can involve component makers, integrators, and specialized applications, while deployment costs, reliability, and customer adoption influence disclosed performance.',
  'Agriculture Tech': 'Agriculture technology applies equipment, biological tools, software, and data to farming and food production. Transactions can span input suppliers, farm systems, and downstream services, while seasonal conditions and fragmented customers shape the evidence available.',
  'Semiconductors': 'Semiconductors are the components and production technologies used in computing, communications, vehicles, and industrial equipment. Transactions can involve chip designers, manufacturing assets, and specialized suppliers, while capital needs, supply relationships, and export rules affect disclosure.',
  'Real Estate': 'Real estate covers the ownership, development, operation, and financing of property. Transactions commonly involve property acquisitions, portfolios, development projects, and operating platforms, with asset quality, occupancy, and financing terms shaping reported information.',
  'Cybersecurity': 'Cybersecurity products and services help organizations protect systems, networks, software, and data. Transactions often involve software vendors and specialist service providers, while customer confidentiality and changing threat conditions can constrain public performance details.',
  'Energy': 'The energy sector produces, converts, transports, stores, and supplies energy. Transactions can involve operating assets, infrastructure, project rights, and technology providers, while regulation, commodity exposure, and long-term contracts affect valuation and disclosure.',
})

const GENERIC_OVERVIEW = 'This sector includes organizations that provide products and services in its field. Its structure and transaction activity vary by geography and by the needs of its customers.'

export function getSectorOverview(sector) {
  const name = String(sector ?? '').trim()
  if (SECTOR_OVERVIEWS[name]) return SECTOR_OVERVIEWS[name]
  if (/^education technology$/i.test(name)) return SECTOR_OVERVIEWS['Education Tech']
  return null
}

export function buildSectorOverviewPrompt(sector, geography, searchTopic = '') {
  const focus = String(searchTopic || sector).trim()
  return `Write a generic overview of ${focus}, the user's requested focus within the broader ${sector} category. Use ${geography} only as a heading label. Write exactly two or three sentences about what this specific kind of business does, its structural drivers, and typical transaction forms or disclosure limits. Do not make geography-specific claims. Do not include any numbers, dates, named companies, named organizations, or proper nouns. Start each sentence with a generic phrase such as "This sector", "Its structure", or "Transactions". Return only the overview prose.`
}

export function validateGeneratedSectorOverview(text) {
  const value = String(text ?? '').trim()
  if (!value || /\d/.test(value)) return null
  const sentences = value.split(/(?<=[.!?])\s+/).filter(Boolean)
  if (sentences.length < 2 || sentences.length > 3) return null
  const safeStarts = /^(?:This sector|The sector|Its (?:structure|operations|products|services)|Transactions)\b/i
  for (const sentence of sentences) {
    const start = sentence.match(safeStarts)
    if (!start) return null
    const remainder = sentence.slice(start[0].length)
    if (/\b[A-Z][A-Za-z0-9&.'’-]*\b|\b[A-Z]{2,}\b/.test(remainder)) return null
  }
  return value
}

export { GENERIC_OVERVIEW }
