import { Outlet } from 'react-router-dom';

const Layout = () => {
  return (
    <div className="min-h-screen w-full bg-[#F8FAFC]">
      <Outlet />
    </div>
  );
};

export default Layout;
