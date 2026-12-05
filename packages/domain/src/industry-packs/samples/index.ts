import type { IndustryKey } from '../types';
import { clinicSample } from './clinic';
import { furnitureSample } from './furniture';
import { realEstateSample } from './real-estate';
import { retailSample } from './retail';
import { spaSample } from './spa';
import type { SampleFile } from './types';

export * from './types';
export { SAMPLE_NAMES } from './names';

export const SAMPLES: Record<IndustryKey, SampleFile> = { retail: retailSample, spa: spaSample, real_estate: realEstateSample, furniture: furnitureSample, clinic: clinicSample };
