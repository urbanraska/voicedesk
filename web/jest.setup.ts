import "@testing-library/jest-dom";
// recharts' ResponsiveContainer needs ResizeObserver, which jsdom lacks.
global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
