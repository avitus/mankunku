// Editorial listening proposals. Each pair counts attacks from the start of one
// complete version. Prefer a breath, a held landing or a beat boundary. Never
// join sources or change the pickup to make a phrase easier.
export const stageEnds: Record<string, [number, number]> = {
	'head-1024-full': [3, 7], 'head-1054-full': [4, 6], 'head-1083-full': [3, 6],
	'head-1055': [3, 6], 'head-122': [3, 4], 'head-127': [3, 4],
	'head-59': [3, 4], 'head-94': [3, 4], 'head-77': [3, 4],
	'std-005': [3, 4], 'std-006': [3, 5], 'std-008': [3, 4],
	'std-017': [3, 4], 'std-026': [4, 6], 'std-035': [4, 5],
	'std-048': [3, 5], 'std-052': [4, 6], 'std-055': [4, 6],
	'std-083': [3, 5], 'std-092': [3, 4], 'std-102': [3, 4],
	'std-103': [3, 4], 'std-106': [3, 4], 'std-107': [3, 4],
	'std-111': [3, 5], 'std-115': [3, 6], 'std-116': [4, 6],
	'std-128': [3, 6], 'std-129': [3, 7], 'std-130': [3, 7],
	'std-131': [3, 6], 'std-132': [4, 7], 'std-133': [3, 7],
	'std-134': [4, 7], 'std-137': [4, 6], 'std-143': [4, 6],
	'std-146': [3, 7], 'std-147': [5, 8], 'std-149': [3, 6],
	'std-150': [3, 7], 'std-151': [3, 5], 'std-152': [4, 6],
	'std-153': [4, 8], 'std-154': [3, 7], 'std-155': [3, 6],
	'std-159': [3, 7], 'std-160': [3, 7], 'std-161': [3, 7],
	'std-162': [3, 9], 'std-163': [3, 7], 'std-164': [4, 8],
	'std-165': [3, 7], 'std-166': [4, 9], 'std-167': [3, 6],
	'std-169': [3, 8]
};
