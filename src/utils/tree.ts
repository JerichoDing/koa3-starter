/**
 * 通过两次遍历将扁平数组组装成树，先建立节点索引，再按父标识挂载子节点。
 * 每个节点使用浅复制并重新创建 children 数组，不直接修改输入节点；其他嵌套值仍共享引用。
 * 父标识为假值或未在索引中找到父节点时，将该节点视为根节点。
 *
 * @param items 扁平节点数组；调用方应保证主键适合用作普通对象属性且唯一，父子关系无环。
 * @param idKey 主键字段名，默认为 id。
 * @param parentIdKey 父节点标识字段名，默认为 parentId。
 * @param childrenKey 输出子节点数组的字段名，默认为 children，并覆盖输入中的同名属性。
 * @returns 按输入遍历顺序排列的根节点数组；同一父节点的子节点也保留输入顺序。
 * @remarks 不校验重复主键、循环引用或节点形状；重复主键会覆盖索引，非法关系不保证形成有效树。
 */
export const listToTree = (items: any[], idKey = 'id', parentIdKey = 'parentId', childrenKey = 'children') => {
  const map: any = {};
  const tree: any[] = [];

  // 先复制所有节点，使子节点排在父节点之前的输入也能按索引建立关联。
  items.forEach((item) => {
    map[item[idKey]] = { ...item, [childrenKey]: [] };
  });

  // 第二次遍历仅建立引用关系，不需要递归。
  items.forEach((item) => {
    const node = map[item[idKey]];
    const parentId = item[parentIdKey];
    
    // 所有假值父标识（包括 0、null、undefined 和空字符串）或缺失父节点都视为根节点。
    if (!parentId || parentId === 0 || !map[parentId]) {
      tree.push(node);
    } else {
      map[parentId][childrenKey].push(node);
    }
  });

  return tree;
};
