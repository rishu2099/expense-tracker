import React, { useEffect, useState } from "react";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import { useUserAuth } from "../../hooks/useUserAuth";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import IncomeOverview from "../../components/Income/IncomeOverview";
import TransactionInfoCard from "../../components/Cards/TransactionInfoCard";
import AddIncomeModal from "../../components/Income/AddIncomeModal";
import moment from "moment";
import { LuDownload } from "react-icons/lu";
import toast, { Toaster } from "react-hot-toast";

const Income = () => {
  useUserAuth();

  const [incomeData, setIncomeData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [openAddIncomeModal, setOpenAddIncomeModal] = useState(false);

  // Get all income details
  const fetchIncomeDetails = async () => {
    if (loading) return;

    setLoading(true);

    try {
      const response = await axiosInstance.get(
        API_PATHS.INCOME.GET_ALL_INCOME
      );

      if (response.data) {
        setIncomeData(response.data);
      }
    } catch (error) {
      console.error(
        "Something went wrong. Please try again.",
        error
      );
    } finally {
      setLoading(false);
    }
  };

  // Handle Add Income
  const handleAddIncome = async (income) => {
    const { source, amount, date, icon } = income;

    // Validation: Check for missing fields
    if (!source || !source.trim()) {
      toast.error("Please enter the income source");
      return;
    }

    if (!amount || isNaN(amount) || Number(amount) <= 0) {
      toast.error("Please enter a valid positive amount");
      return;
    }

    if (!date) {
      toast.error("Please select a date");
      return;
    }

    try {
      await axiosInstance.post(API_PATHS.INCOME.ADD_INCOME, {
        source: source.trim(),
        amount: Number(amount),
        date,
        icon: icon || "",
      });

      toast.success("Income added successfully");
      setOpenAddIncomeModal(false);
      fetchIncomeDetails();
    } catch (error) {
      console.error(
        "Error adding income:",
        error.response?.data?.message || error.message
      );
      toast.error(
        error.response?.data?.message || "Failed to add income"
      );
    }
  };

  // Handle delete income
  const deleteIncome = async (id) => {
    try {
      await axiosInstance.delete(API_PATHS.INCOME.DELETE_INCOME(id));
      toast.success("Income deleted successfully");
      fetchIncomeDetails();
    } catch (error) {
      console.error(
        "Error deleting income:",
        error.response?.data?.message || error.message
      );
      toast.error("Failed to delete income");
    }
  };

  // Handle Excel download
  const handleDownloadExcel = async () => {
    try {
      const response = await axiosInstance.get(
        API_PATHS.INCOME.DOWNLOAD_INCOME,
        {
          responseType: "blob",
        }
      );

      // Create a URL for the blob
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", "income_details.xlsx");
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Error downloading income details:", error);
      toast.error("Failed to download income details");
    }
  };

  useEffect(() => {
    fetchIncomeDetails();
  }, []);

  return (
    <DashboardLayout activeMenu="Income">
      <div className="my-5 mx-auto">
        <IncomeOverview
          transactions={incomeData}
          onAddIncome={() => setOpenAddIncomeModal(true)}
        />

        <div className="card mt-6">
          <div className="flex items-center justify-between">
            <h5 className="text-lg">Income Sources</h5>

            <button className="card-btn" onClick={handleDownloadExcel}>
              <LuDownload className="text-base" /> Download
            </button>
          </div>

          {loading ? (
            <div className="py-8 text-center text-gray-400 text-sm">
              Loading income details...
            </div>
          ) : incomeData.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
              {incomeData.map((item) => (
                <TransactionInfoCard
                  key={item._id}
                  title={item.source}
                  icon={item.icon}
                  date={moment(item.date).format("Do MMM YYYY")}
                  amount={item.amount}
                  type="income"
                  onDelete={() => deleteIncome(item._id)}
                />
              ))}
            </div>
          ) : (
            <div className="py-8 text-center text-gray-400 text-sm">
              No income sources found.
            </div>
          )}
        </div>
      </div>

      {openAddIncomeModal && (
        <AddIncomeModal
          isOpen={openAddIncomeModal}
          onClose={() => setOpenAddIncomeModal(false)}
          onAddIncome={handleAddIncome}
        />
      )}

      <Toaster position="bottom-right" />
    </DashboardLayout>
  );
};

export default Income;
